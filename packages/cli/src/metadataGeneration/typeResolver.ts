import { assertNever, Tsoa } from '@iffa/tsoa-runtime';
import { isDeepStrictEqual } from 'node:util';
import * as ts from 'typescript';
import { safeFromJson } from '../utils/jsonUtils';
import { getDecorators, getNodeFirstDecoratorValue, isDecorator } from './../utils/decoratorUtils';
import { getJSDocComment, getJSDocComments, getJSDocTagNames, isExistJSDocTag } from './../utils/jsDocUtils';
import { getPropertyValidators } from './../utils/validatorUtils';
import { throwUnless } from '../utils/flowUtils';
import { GenerateMetadataError, GenerateMetaDataWarning } from './exceptions';
import { getExtensions, getExtensionsFromJSDocComments } from './extension';
import { getInitializerValue } from './initializer-value';
import { MetadataGenerator } from './metadataGenerator';
import { isOptionalTupleElement, isRestTupleElement, isSynthetic, syntheticChildTypes, tupleElementNode } from './syntheticChildType';

import { PrimitiveTransformer } from './transformer/primitiveTransformer';
import { DateTransformer } from './transformer/dateTransformer';
import { EnumTransformer } from './transformer/enumTransformer';
import { PropertyTransformer } from './transformer/propertyTransformer';
import { ReferenceTransformer } from './transformer/referenceTransformer';

const localReferenceTypeCache: { [typeName: string]: Tsoa.ReferenceType } = {};
const inProgressTypes: { [typeName: string]: Array<(realType: Tsoa.ReferenceType) => void> } = {};

type UsableDeclaration = ts.InterfaceDeclaration | ts.ClassDeclaration | ts.PropertySignature | ts.TypeAliasDeclaration | ts.EnumMember;
type UsableDeclarationWithoutPropertySignature = Exclude<UsableDeclaration, ts.PropertySignature>;
interface Context {
  [name: string]: {
    type: ts.TypeNode;
    name: string;
    /** What the type parameters inside `type` stand for. They belong to the place that wrote the argument. */
    context: Context;
    parameter: ts.Type;
    /** The checker's type for the argument. A printed node has none unless the type it was printed from is known. */
    argument?: ts.Type;
    isInferred: boolean;
  };
}

/** A type node and what the type parameters in it stand for. */
interface WrittenType {
  node: ts.TypeNode;
  context: Context;
}

type MemberDeclaration = (ts.PropertySignature | ts.PropertyDeclaration | ts.ParameterDeclaration) & { type: ts.TypeNode };

interface TupleElement {
  type: Tsoa.Type;
  kind: 'required' | 'optional' | 'rest';
}

const checkedBuiltInNames = new Set(['Buffer', 'Readable', 'ReadonlyArray', 'Set', 'ReadonlySet', 'Map', 'ReadonlyMap', 'WeakSet', 'WeakMap', 'Uppercase', 'Lowercase', 'Capitalize', 'Uncapitalize']);

export class TypeResolver {
  private childTypes?: ReadonlyMap<ts.Node, ts.Type>;
  /** The members of the `T` that this mapped type reads. */
  private mappedMembers?: WrittenType[];
  /** Those members by the array or tuple that each is mapped to. */
  private mappedArrays?: Map<ts.Type | 'unknown', WrittenType[]>;
  /** Those members that have a property, by its declaration. More than one is told apart by the type the property is mapped to. */
  private mappedOwners?: Map<ts.Declaration, { all: WrittenType[]; byType?: Map<ts.Type | undefined, WrittenType[]> }>;

  constructor(
    private readonly typeNode: ts.TypeNode,
    public readonly current: MetadataGenerator,
    private readonly parentNode?: ts.Node,
    public context: Context = {},
    public readonly referencer?: ts.Type,
    private readonly enclosingDeclaration?: ts.Node,
    /** Whether the node was printed for code without an annotation. Its JSDoc is left out, because tsrs declarations don't have it. */
    private readonly isInferred = false,
  ) {
    if (isSynthetic(typeNode)) {
      // Types are printed with their arguments filled in. A `T` in one is a model of that name, unless the argument wasn't known.
      this.context = Object.fromEntries(Object.entries(context).filter(([, { argument }]) => !argument));
    }
  }

  /** A resolver for the type the checker infers where the code has no annotation. */
  public static forInferredType(type: ts.Type, current: MetadataGenerator, parentNode?: ts.Node): TypeResolver {
    const node = current.typeChecker.typeToTypeNode(type, undefined, ts.NodeBuilderFlags.NoTruncation)!;
    return new TypeResolver(node, current, parentNode, undefined, type, undefined, true);
  }

  public static clearCache() {
    Object.keys(localReferenceTypeCache).forEach(key => {
      delete localReferenceTypeCache[key];
    });

    Object.keys(inProgressTypes).forEach(key => {
      delete inProgressTypes[key];
    });
  }

  public resolve(): Tsoa.Type {
    const partentJsDocTagNames = this.parentNode ? getJSDocTagNames(this.parentNode) : undefined;
    const primitiveType = new PrimitiveTransformer().transform(this.current.defaultNumberType, this.typeNode, partentJsDocTagNames);
    if (primitiveType) {
      return primitiveType;
    }

    if (ts.isArrayTypeNode(this.typeNode)) {
      const arrayMetaType: Tsoa.ArrayType = {
        dataType: 'array',
        elementType: this.child(this.typeNode.elementType).resolve(),
      };
      return arrayMetaType;
    }

    if (ts.isRestTypeNode(this.typeNode)) {
      return this.child(this.typeNode.type).resolve();
    }

    if (ts.isUnionTypeNode(this.typeNode)) {
      const types = this.typeNode.types.map(type => this.child(type).resolve()).filter(type => type.dataType !== 'never');

      if (types.length === 0) {
        return { dataType: 'never' };
      }

      const unionMetaType: Tsoa.UnionType = {
        dataType: 'union',
        types,
      };
      return unionMetaType;
    }

    if (ts.isIntersectionTypeNode(this.typeNode)) {
      const typeChecker = this.current.typeChecker;
      const resolvedMembers = this.typeNode.types.map(type => ({ type, resolved: isSynthetic(type) ? undefined : typeChecker.getTypeFromTypeNode(type) }));
      const hasPrimitive = resolvedMembers.some(
        ({ resolved }) => resolved && resolved.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.BooleanLike),
      );
      const members = resolvedMembers
        .filter(({ type, resolved }) => type.kind !== ts.SyntaxKind.UnknownKeyword && !(resolved && resolved.flags & ts.TypeFlags.Unknown))
        // A brand such as `string & { readonly __brand?: true }` only exists in TypeScript, so the schema is the primitive.
        .filter(({ resolved }) => !(hasPrimitive && resolved && isBrand(resolved, typeChecker)))
        .map(({ type }) => type);
      const types = members.map(type => this.child(type).resolve());

      if (types.some(type => type.dataType === 'never')) {
        return { dataType: 'never' };
      }
      if (types.length === 0 || members.some(type => type.kind === ts.SyntaxKind.AnyKeyword)) {
        return { dataType: 'any' };
      }
      if (types.length === 1) {
        return types[0];
      }

      const intersectionMetaType: Tsoa.IntersectionType = {
        dataType: 'intersection',
        types,
      };

      return intersectionMetaType;
    }

    if (ts.isTupleTypeNode(this.typeNode)) {
      return this.resolveTuple(this.typeNode);
    }

    if (this.typeNode.kind === ts.SyntaxKind.NeverKeyword) {
      return { dataType: 'never' };
    }

    if (this.typeNode.kind === ts.SyntaxKind.AnyKeyword || this.typeNode.kind === ts.SyntaxKind.UnknownKeyword) {
      const literallyAny: Tsoa.AnyType = {
        dataType: 'any',
      };
      return literallyAny;
    }

    if (ts.isLiteralTypeNode(this.typeNode)) {
      const enumType: Tsoa.EnumType = {
        dataType: 'enum',
        enums: [this.getLiteralValue(this.typeNode)],
      };
      return enumType;
    }

    if (ts.isTypeLiteralNode(this.typeNode)) {
      const properties = this.typeNode.members.filter(ts.isPropertySignature).reduce<Tsoa.Property[]>((res, propertySignature: ts.PropertySignature) => {
        const name = this.getPropertyName(propertySignature);
        if (name === undefined) {
          return res;
        }
        const type = this.child(propertySignature.type as ts.TypeNode, propertySignature).resolve();
        const documented = this.documentedProperty(propertySignature, name);

        const def = TypeResolver.getDefault(documented, this.current.typeChecker);
        const property: Tsoa.Property = {
          example: this.getNodeExample(documented),
          default: def,
          description: this.getNodeDescription(documented),
          format: this.getNodeFormat(documented),
          name,
          required: !propertySignature.questionToken,
          type,
          validators: getPropertyValidators(documented) || {},
          deprecated: isExistJSDocTag(documented, tag => tag.tagName.text === 'deprecated'),
          title: this.getNodeTitle(documented),
          extensions: this.getNodeExtension(documented),
        };

        res.push(property);
        return res;
      }, []);
      properties.reverse();

      const indexMember = this.typeNode.members.find(member => ts.isIndexSignatureDeclaration(member));
      let additionalType: Tsoa.Type | undefined;

      if (indexMember) {
        /* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
        const indexSignatureDeclaration = indexMember as ts.IndexSignatureDeclaration;
        const indexType = this.child(indexSignatureDeclaration.parameters[0].type as ts.TypeNode).resolve();

        throwUnless(indexType.dataType === 'string', () => new GenerateMetadataError(`Only string indexers are supported.`, this.typeNode));

        additionalType = this.child(indexSignatureDeclaration.type).resolve();
      }

      const objLiteral: Tsoa.NestedObjectLiteralType = {
        additionalProperties: indexMember && additionalType,
        dataType: 'nestedObjectLiteral',
        properties,
      };
      return objLiteral;
    }

    if (this.typeNode.kind === ts.SyntaxKind.ObjectKeyword) {
      return { dataType: 'object' };
    }

    if (ts.isMappedTypeNode(this.typeNode)) {
      const mappedTypeNode = this.typeNode;

      const calcMappedType = (type: ts.Type): Tsoa.Type => {
        if (this.hasFlag(type, ts.TypeFlags.Never)) {
          return { dataType: 'never' };
        } else if (type.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike | ts.TypeFlags.BooleanLike)) {
          // `Partial<string>` is `string`. Without InTypeAlias a boolean prints as the alias itself.
          return this.printedResolver(type, mappedTypeNode, undefined, ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias).resolve();
        } else if (this.hasFlag(type, ts.TypeFlags.Union)) {
          //Intersections are not interesting somehow...
          const types = (type as ts.UnionType).types;
          const resolvedTypes = types.map(calcMappedType);
          return {
            dataType: 'union',
            types: resolvedTypes,
          };
        } else if (this.hasFlag(type, ts.TypeFlags.Undefined)) {
          return {
            dataType: 'undefined',
          };
        } else if (this.hasFlag(type, ts.TypeFlags.Null)) {
          return {
            dataType: 'enum',
            enums: [null],
          };
        } else if (this.current.typeChecker.isArrayType(type) || this.current.typeChecker.isTupleType(type)) {
          return this.resolveMappedArray(type as ts.TypeReference, mappedTypeNode);
        } else if (this.hasFlag(type, ts.TypeFlags.Object)) {
          const typeProperties: ts.Symbol[] = type.getProperties();
          const properties: Tsoa.Property[] = typeProperties
            // Ignore methods, getter, setter and @ignored props
            .filter(property => !this.isIgnoredSymbol(property))
            // Transform to property
            .map(property => this.propertyOfSymbol(property, this.typeNode, this.mappedPropertyResolver(property, mappedTypeNode)));

          const objectLiteral: Tsoa.NestedObjectLiteralType = {
            dataType: 'nestedObjectLiteral',
            properties,
          };

          // For pure-dictionary mapped types with a string key (e.g. Record<string, V>),
          // read the value type directly from the AST. This preserves union members like
          // null/undefined that TypeScript's getIndexInfosOfType can strip when
          // strictNullChecks is off, making Record<string, string | null> behave the same
          // as the equivalent index-signature form { [k: string]: string | null }.
          // We resolve the constraint via lightweight context-only lookup (not full TypeResolver)
          // to avoid infinite recursion on complex mapped types like Partial<T>.
          if (objectLiteral.properties.length === 0 && mappedTypeNode.type !== undefined) {
            const constraintNode = mappedTypeNode.typeParameter.constraint;
            if (constraintNode !== undefined && this.isStringConstraintNode(constraintNode)) {
              try {
                objectLiteral.additionalProperties = new TypeResolver(mappedTypeNode.type, this.current, mappedTypeNode, this.context).resolve();
                return objectLiteral;
              } catch {
                // Fall through to getIndexInfosOfType
              }
            }
          }

          const indexInfos = this.current.typeChecker.getIndexInfosOfType(type);
          const indexTypes = indexInfos.map(indexInfo => this.printedResolver(indexInfo.type, mappedTypeNode).resolve());
          if (indexTypes.length) {
            if (indexTypes.length === 1) {
              objectLiteral.additionalProperties = indexTypes[0];
            } else {
              // { [k: string]: string; } & { [k: number]: number; }

              // A | B is sometimes A type or B type, sometimes optionally accepts both A & B members.
              // Most people & TSOA thinks that A | B can be only A or only B.
              // So we can accept this merge

              //Every additional property key assumed as string
              objectLiteral.additionalProperties = {
                dataType: 'union',
                types: indexTypes,
              };
            }
          }
          return objectLiteral;
        }
        throw new GenerateMetadataError(`Unhandled mapped type has found, flags: ${type.flags}`, this.typeNode);
      };

      const referencer = this.getReferencer();
      const result: Tsoa.Type = calcMappedType(referencer);
      return result;
    }

    if (ts.isConditionalTypeNode(this.typeNode)) {
      const referencer = this.getReferencer();
      let resolver = this.printedResolver(referencer, this.typeNode);
      if (ts.isTypeReferenceNode(resolver.typeNode)) {
        const [, name] = this.calcTypeReferenceTypeName(resolver.typeNode);
        if (inProgressTypes[name]) {
          resolver = this.printedResolver(referencer, this.typeNode, undefined, ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias);
        }
      }
      if (ts.isConditionalTypeNode(resolver.typeNode)) {
        throw new GenerateMetadataError(`The conditional type ${this.current.typeChecker.typeToString(referencer)} did not resolve.`, this.typeNode);
      }
      return resolver.resolve();
    }

    // keyof & readonly arrays
    if (ts.isTypeOperatorNode(this.typeNode)) {
      return this.resolveTypeOperatorNode(this.typeNode, this.current.typeChecker, this.current, this.context, this.parentNode);
    }

    // Indexed type
    if (ts.isIndexedAccessTypeNode(this.typeNode)) {
      const member = this.context[memberAccess(this.typeNode) ?? ''];
      if (member) {
        return new TypeResolver(member.type, this.current, this.parentNode, member.context).resolve();
      }
      return this.resolveIndexedAccessTypeNode(this.typeNode, this.current.typeChecker);
    }

    if (ts.isTemplateLiteralTypeNode(this.typeNode)) {
      return this.resolveStringType(this.getReferencer());
    }

    if (ts.isTypeQueryNode(this.typeNode)) {
      return this.resolveEvaluatedType();
    }

    if (ts.isParenthesizedTypeNode(this.typeNode)) {
      return new TypeResolver(this.typeNode.type, this.current, this.typeNode, this.context, this.referencer, this.enclosingDeclaration, this.isInferred).resolve();
    }

    throwUnless(this.typeNode.kind === ts.SyntaxKind.TypeReference, () => new GenerateMetadataError(`Unknown type: ${ts.SyntaxKind[this.typeNode.kind]}`, this.typeNode));

    return this.resolveTypeReferenceNode(this.typeNode as ts.TypeReferenceNode, this.current, this.context, this.parentNode);
  }

  /** A spread adds the elements of its tuple. Spreading a union of tuples gives a tuple for each of them. */
  private resolveTuple(node: ts.TupleTypeNode): Tsoa.Type {
    let tuples: TupleElement[][] = [[]];
    for (const element of node.elements) {
      const elementNode = tupleElementNode(element);
      const written = ts.isNamedTupleMember(element) || ts.isRestTypeNode(element) ? element.type : element;
      const isSpread = isRestTupleElement(element) && elementNode === written;
      const spreads = isSpread
        ? spreadElements(this.resolveSpread(elementNode, element))
        : [[{ type: this.child(elementNode, element).resolve(), kind: isRestTupleElement(element) ? 'rest' : isOptionalTupleElement(element) ? 'optional' : 'required' } as const]];
      tuples = tuples.flatMap(tuple => spreads.map(spread => [...tuple, ...spread]));
    }

    const types = tuples.map(tupleOf);
    return types.length === 1 ? types[0] : types.length ? { dataType: 'union', types } : { dataType: 'never' };
  }

  private resolveSpread(node: ts.TypeNode, element: ts.TypeNode): Tsoa.Type {
    const resolver = this.child(node, element);
    const resolved = resolver.resolve();
    const type = isUnfinished(resolved) ? (resolver.referencer ?? this.checkedType(node)) : undefined;
    if (!type) {
      return resolved;
    }
    // An alias that contains this tuple has no elements to read yet. The checker knows them, but an object among them can contain the tuple again.
    const read = (type: ts.Type): Tsoa.Type => {
      const printed = this.printedResolver(type, element, undefined, ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias);
      return new TypeResolver(withoutInlineTypes(printed.typeNode), this.current, element, this.context).resolve();
    };
    return type.isUnion() ? { dataType: 'union', types: type.types.map(read) } : read(type);
  }

  /** The checker maps an array or a tuple element by element. An element it leaves alone keeps its written type, like a mapped property. */
  private resolveMappedArray(type: ts.TypeReference, mappedTypeNode: ts.MappedTypeNode): Tsoa.Type {
    const elementTypes = this.current.typeChecker.getTypeArguments(type);
    const elements = this.mappedElements(type, mappedTypeNode);
    const elementTypeOf = (index: number): Tsoa.Type => {
      const written = elements.length === elementTypes.length ? this.mappedMemberResolver(elements[index], elementTypes[index], mappedTypeNode, mappedTypeNode) : undefined;
      return (written ?? this.printedResolver(elementTypes[index], mappedTypeNode)).resolve();
    };

    if (this.current.typeChecker.isArrayType(type)) {
      return { dataType: 'array', elementType: elementTypeOf(0) };
    }
    const { elementFlags } = (type as ts.TupleTypeReference).target;
    return tupleOf(
      elementTypes.map((_, index) => ({
        type: elementTypeOf(index),
        kind: elementFlags[index] & ts.ElementFlags.Variable ? 'rest' : elementFlags[index] & ts.ElementFlags.Optional ? 'optional' : 'required',
      })),
    );
  }

  /** The elements of the array or tuple that `{ [K in keyof T]: ... }` maps to this type, or none when `T` is written another way. */
  private mappedElements(type: ts.Type, mappedTypeNode: ts.MappedTypeNode): WrittenType[] {
    const { typeChecker } = this.current;
    const constraint = mappedTypeNode.typeParameter.constraint;
    const name = constraint && ts.isTypeOperatorNode(constraint) ? plainName(constraint.type) : undefined;
    const source = name === undefined ? undefined : this.context[name];
    const access = mappedAccess(mappedTypeNode);
    if (name === undefined || !source || (access && plainName(access.objectType) !== name)) {
      return [];
    }
    // The checker maps each member of a union. Members that map to the same type become one, whose elements can be either.
    const mapped = typeChecker.getTypeFromTypeNode(mappedTypeNode);
    this.mappedArrays ??= groupBy<WrittenType, ts.Type | 'unknown'>(this.writtenMembers({ node: source.type, context: source.context }), ({ node, context }) => {
      if (isSynthetic(node)) {
        return ['unknown'];
      }
      const argument = this.instantiate(typeChecker.getTypeFromTypeNode(node), context);
      const result = this.instantiate(mapped, { ...this.context, [name]: { ...source, argument } });
      return result.isUnion() ? result.types : [result];
    });
    const matches = [...(this.mappedArrays.get(type) ?? []), ...(this.mappedArrays.get('unknown') ?? [])];
    return matches.length === 1 ? (this.writtenElements(matches[0]) ?? []) : [];
  }

  /** The elements of an array or a tuple as they are written, with those of a spread tuple in its place. Undefined when a part is written another way. */
  private writtenElements({ node, context }: WrittenType): WrittenType[] | undefined {
    if (isSynthetic(node)) {
      return undefined;
    }
    if (ts.isArrayTypeNode(node)) {
      return [{ node: node.elementType, context }];
    }
    if (ts.isTypeReferenceNode(node) && this.isArrayReference(node)) {
      return [{ node: node.typeArguments![0], context }];
    }
    if (!ts.isTupleTypeNode(node)) {
      return undefined;
    }
    const elements: WrittenType[] = [];
    for (const element of node.elements) {
      if (isRestTupleElement(element)) {
        const spread = this.writtenMembers({ node: (element as ts.RestTypeNode | ts.NamedTupleMember).type, context });
        const spreadElements = spread.length === 1 ? this.writtenElements(spread[0]) : undefined;
        if (!spreadElements) {
          return undefined;
        }
        elements.push(...spreadElements);
      } else {
        elements.push({ node: tupleElementNode(element), context });
      }
    }
    return elements;
  }

  private isArrayReference(node: ts.TypeReferenceNode): boolean {
    return node.typeArguments?.length === 1 && this.current.typeChecker.isArrayType(this.current.typeChecker.getTypeFromTypeNode(node)) && !this.aliasDeclaration(node);
  }

  private aliasDeclaration(node: ts.TypeReferenceNode): ts.TypeAliasDeclaration | undefined {
    return this.getModelTypeDeclarations(node.typeName).find(ts.isTypeAliasDeclaration);
  }

  /** The members of a union, or the type itself, as they are written behind type parameters, aliases and mappings such as `Partial`. */
  private writtenMembers({ node, context }: WrittenType): WrittenType[] {
    if (isSynthetic(node)) {
      return [{ node, context }];
    }
    if (ts.isMappedTypeNode(node)) {
      const access = mappedAccess(node);
      const source = access && access === node.type && context[plainName(access.objectType) ?? ''];
      return source ? this.writtenMembers({ node: source.type, context: source.context }) : [{ node, context }];
    }
    if (ts.isParenthesizedTypeNode(node) || (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword)) {
      return this.writtenMembers({ node: node.type, context });
    }
    if (ts.isUnionTypeNode(node)) {
      return node.types.flatMap(member => this.writtenMembers({ node: member, context }));
    }
    if (ts.isTypeReferenceNode(node)) {
      const bound = context[plainName(node) ?? ''];
      if (bound) {
        return this.writtenMembers({ node: bound.type, context: bound.context });
      }
      const alias = this.aliasDeclaration(node);
      if (alias) {
        return this.writtenMembers({ node: alias.type, context: this.contextOf({ node, context }) });
      }
    }
    return [{ node, context }];
  }

  /** What the type parameters of the declaration that a reference names stand for. */
  private contextOf({ node, context }: WrittenType): Context {
    return ts.isTypeReferenceNode(node) ? new TypeResolver(node, this.current, undefined, context).typeArgumentsToContext(node, node.typeName) : context;
  }

  /** A resolver that reads a mapped property as its declaration writes it, or undefined when only the checker knows the type. */
  private mappedPropertyResolver(property: ts.Symbol, mappedTypeNode: ts.MappedTypeNode): TypeResolver | undefined {
    const { typeChecker } = this.current;
    const declaration = this.getOneOrigDeclaration(property);
    if (!declaration || !isMemberDeclaration(declaration)) {
      return undefined;
    }
    const mapped = typeChecker.getTypeOfSymbolAtLocation(property, mappedTypeNode);
    if (!ts.isParameter(declaration) && keepsMember(mappedTypeNode) && this.keepsWrittenType(declaration.type, mapped)) {
      return new TypeResolver(declaration.type, this.current, declaration);
    }
    // Printing only loses the name of an alias.
    const member = namesType(declaration.type) ? this.writtenProperty(property.name, declaration, mapped, mappedTypeNode) : undefined;
    return member && this.mappedMemberResolver(member, mapped, mappedTypeNode, declaration);
  }

  /** The type that a property has in `T`, as its declaration writes it. Undefined when it could also come from somewhere else. */
  private writtenProperty(propertyName: string, declaration: MemberDeclaration, mapped: ts.Type, mappedTypeNode: ts.MappedTypeNode): WrittenType | undefined {
    const { typeChecker } = this.current;
    const sourceName = plainName(mappedAccess(mappedTypeNode)?.objectType);
    const source = sourceName === undefined ? undefined : this.context[sourceName];
    if (sourceName === undefined || !source) {
      return undefined;
    }
    const typeOfProperty = (type: ts.Type) => {
      const property = typeChecker.getPropertyOfType(type, propertyName);
      return property && typeChecker.getTypeOfSymbolAtLocation(property, mappedTypeNode);
    };
    const typeOfMember = ({ node, context }: WrittenType) => this.instantiate(typeChecker.getTypeFromTypeNode(node), context);

    const members = (this.mappedMembers ??= this.writtenMembers({ node: source.type, context: source.context }));
    if (members.some(({ node }) => isSynthetic(node))) {
      return undefined;
    }
    this.mappedOwners ??= new Map();
    let candidates = this.mappedOwners.get(declaration);
    if (!candidates) {
      const all = members.filter(member => {
        const property = typeChecker.getPropertyOfType(typeOfMember(member), propertyName);
        return property && (property.declarations?.includes(declaration) || this.getOneOrigDeclaration(property) === declaration);
      });
      const mappedType = typeChecker.getTypeFromTypeNode(mappedTypeNode);
      const resultOf = (owner: WrittenType) => typeOfProperty(this.instantiate(mappedType, { ...this.context, [sourceName]: { ...source, argument: typeOfMember(owner) } }));
      candidates = { all, byType: all.length > 1 ? groupBy(all, owner => [resultOf(owner)]) : undefined };
      this.mappedOwners.set(declaration, candidates);
    }
    const owners = candidates.byType ? (candidates.byType.get(mapped) ?? []) : candidates.all;
    if (owners.length !== 1) {
      return undefined;
    }

    const [owner] = owners;
    const parent = ts.isParameter(declaration) ? declaration.parent.parent : declaration.parent;
    const declarations = ts.isTypeReferenceNode(owner.node) ? this.getModelTypeDeclarations(owner.node.typeName) : [];
    if (owner.node !== parent && !declarations.some(node => ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node))) {
      return undefined;
    }
    // An inherited property is only readable when it uses no type parameter.
    const context = owner.node === parent || declarations.some(node => node === parent) ? this.contextOf(owner) : {};
    const type = typeOfProperty(typeOfMember(owner));
    return type && this.keepsWrittenType(declaration.type, type, context) ? { node: declaration.type, context } : undefined;
  }

  /**
   * A resolver for a property or an element of a mapped type that reads it as written, which keeps the validators of an alias.
   * It reads the member itself when the mapping leaves it alone, or the mapping around the member, as in `T[K] | null`.
   */
  private mappedMemberResolver({ node, context }: WrittenType, mapped: ts.Type, mappedTypeNode: ts.MappedTypeNode, parentNode: ts.Node): TypeResolver | undefined {
    if (isSynthetic(node) || isSynthetic(mappedTypeNode) || !keepsMember(mappedTypeNode)) {
      return undefined;
    }
    if (this.keepsWrittenType(node, mapped, context)) {
      return new TypeResolver(node, this.current, parentNode, context);
    }
    const access = mappedAccess(mappedTypeNode);
    if (!access || access === mappedTypeNode.type || !this.containsPrimitiveAlias(node, context)) {
      return undefined;
    }
    const { typeChecker } = this.current;
    const dropsNull = (part: ts.Node): boolean => (ts.isUnionTypeNode(part) && this.dropsNull(part)) || !!ts.forEachChild(part, dropsNull);
    if (dropsNull(mappedTypeNode.type!)) {
      return undefined;
    }
    if (this.includesUndefined(this.instantiate(typeChecker.getTypeFromTypeNode(node), context)) && !this.includesUndefined(mapped)) {
      return undefined;
    }
    const member = { type: node, name: '', context, parameter: typeChecker.getTypeFromTypeNode(access), isInferred: false };
    return new TypeResolver(mappedTypeNode.type!, this.current, parentNode, { ...this.context, [memberAccess(access)!]: member });
  }

  /** Whether the checker drops a written null, which it does without strictNullChecks. */
  private dropsNull(node: ts.UnionTypeNode): boolean {
    const type = this.current.typeChecker.getTypeFromTypeNode(node);
    return (
      node.types.some(member => ts.isLiteralTypeNode(member) && member.literal.kind === ts.SyntaxKind.NullKeyword) &&
      !(type.isUnion() && type.types.some(member => this.hasFlag(member, ts.TypeFlags.Null)))
    );
  }

  private includesUndefined(type: ts.Type): boolean {
    return (type.isUnion() ? type.types : [type]).some(member => this.hasFlag(member, ts.TypeFlags.Undefined));
  }

  /**
   * Whether a mapped property still has the type its declaration writes, apart from an added `undefined`.
   * The declared type then keeps what printing loses, such as an alias and its validators.
   * A generic instantiation keeps the printed type, which names it the same way.
   */
  private keepsWrittenType(node: ts.TypeNode, mapped: ts.Type, context: Context = {}): boolean {
    const isName = ts.isTypeReferenceNode(node) && !node.typeArguments;
    if (!isName && !this.containsPrimitiveAlias(node, context)) {
      return false;
    }
    const declared = this.instantiate(this.current.typeChecker.getTypeFromTypeNode(node), context);
    if (declared.isTypeParameter()) {
      return false;
    }
    const members = (type: ts.Type) => (type.isUnion() ? type.types : [type]);
    const isUndefined = (type: ts.Type) => this.hasFlag(type, ts.TypeFlags.Undefined);
    const declaredMembers = members(declared).filter(type => !isUndefined(type));
    const mappedMembers = members(mapped).filter(type => !isUndefined(type));
    return (
      declaredMembers.length === mappedMembers.length && declaredMembers.every(type => mappedMembers.includes(type)) && (!members(declared).some(isUndefined) || members(mapped).some(isUndefined))
    );
  }

  /**
   * Whether an array, a union or an object literal names an alias of a primitive, which printing replaces with the
   * primitive. False when a part only resolves in its declaration, such as a type parameter.
   */
  private containsPrimitiveAlias(written: ts.TypeNode, context: Context = {}): boolean {
    const typeChecker = this.current.typeChecker;
    let found = false;
    const isReadable = (node: ts.TypeNode): boolean => {
      if (ts.isArrayTypeNode(node)) {
        return isReadable(node.elementType);
      }
      if (ts.isParenthesizedTypeNode(node) || (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword)) {
        return isReadable(node.type);
      }
      if (ts.isUnionTypeNode(node)) {
        return !this.dropsNull(node) && node.types.every(isReadable);
      }
      if (ts.isTypeLiteralNode(node)) {
        return node.members.every(member => ts.isPropertySignature(member) && member.type && isReadable(member.type));
      }
      if (ts.isTypeReferenceNode(node)) {
        const bound = context[plainName(node) ?? ''];
        if (bound) {
          found ||= !isSynthetic(bound.type) && this.containsPrimitiveAlias(bound.type, bound.context);
          return true;
        }
        const type = typeChecker.getTypeFromTypeNode(node);
        if (node.typeArguments) {
          return typeChecker.isArrayType(type) && node.typeArguments.every(isReadable);
        }
        found ||= (type.flags & (ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) !== 0 && (type.flags & ts.TypeFlags.EnumLike) === 0;
        return !type.isTypeParameter();
      }
      return ts.isLiteralTypeNode(node) || ts.isToken(node);
    };
    return isReadable(written) && found;
  }

  /** A printed type literal has no JSDoc. The declaration the checker keeps for each property has it, e.g. a zod schema's object key. */
  private documentedProperty(signature: ts.PropertySignature, name: string): ts.PropertySignature | ts.PropertyDeclaration | ts.PropertyAssignment {
    const declaration = isSynthetic(signature) && !this.isInferred ? this.referencer?.getProperty(name)?.declarations?.[0] : undefined;
    return declaration && (ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration) || ts.isPropertyAssignment(declaration)) ? declaration : signature;
  }

  private resolveTypeOperatorNode(typeNode: ts.TypeOperatorNode, typeChecker: ts.TypeChecker, current: MetadataGenerator, context: Context, parentNode?: ts.Node): Tsoa.Type {
    switch (typeNode.operator) {
      case ts.SyntaxKind.KeyOfKeyword: {
        // keyof
        const type = isSynthetic(typeNode) && this.referencer ? this.referencer : typeChecker.getTypeFromTypeNode(typeNode);
        if (type.isIndexType()) {
          // in case of generic: keyof T. Not handles all possible cases
          const symbol = type.type.getSymbol();
          if (symbol && type.type.flags & ts.TypeFlags.TypeParameter) {
            const typeName = symbol.getEscapedName();
            throwUnless(typeof typeName === 'string', () => new GenerateMetadataError(`typeName is not string, but ${typeof typeName}`, typeNode));

            if (context[typeName]) {
              const subResult = new TypeResolver(context[typeName].type, current, parentNode, context[typeName].context).resolve();
              if (subResult.dataType === 'any') {
                return {
                  dataType: 'union',
                  types: [{ dataType: 'string' }, { dataType: 'double' }],
                };
              }
              const properties = (subResult as Tsoa.RefObjectType).properties?.map(v => v.name);
              throwUnless(properties, () => new GenerateMetadataError(`TypeOperator 'keyof' on node which have no properties`, context[typeName].type));

              return {
                dataType: 'enum',
                enums: properties,
              };
            }
          }
        } else if (type.isUnion()) {
          const literals = type.types.filter((t): t is ts.LiteralType => t.isLiteral());
          const literalValues: Array<string | number> = [];
          for (const literal of literals) {
            throwUnless(
              typeof literal.value == 'number' || typeof literal.value == 'string',
              () => new GenerateMetadataError(`Not handled key Type, maybe ts.PseudoBigInt ${typeChecker.typeToString(literal)}`, typeNode),
            );
            literalValues.push(literal.value);
          }

          if (!literals.length) {
            const length = type.types.length;
            const someStringFlag = type.types.some(t => t.flags === ts.TypeFlags.String);
            const someNumberFlag = type.types.some(t => t.flags === ts.TypeFlags.Number);
            const someSymbolFlag = type.types.some(t => t.flags === ts.TypeFlags.ESSymbol);

            if (someStringFlag && someNumberFlag) {
              if (length === 2 || (length === 3 && someSymbolFlag)) {
                return {
                  dataType: 'union',
                  types: [{ dataType: 'string' }, { dataType: 'double' }],
                };
              }
            }
          }

          // Warn on nonsense (`number`, `typeof Symbol.iterator`)
          if (type.types.find(t => !t.isLiteral()) !== undefined) {
            const problems = type.types.filter(t => !t.isLiteral()).map(t => typeChecker.typeToString(t));
            this.current.Warn(new GenerateMetaDataWarning(`Skipped non-literal type(s) ${problems.join(', ')}`, typeNode).toString());
          }

          const stringMembers = literalValues.filter(v => typeof v == 'string');
          const numberMembers = literalValues.filter(v => typeof v == 'number');
          if (stringMembers.length && numberMembers.length) {
            return {
              dataType: 'union',
              types: [
                { dataType: 'enum', enums: stringMembers },
                { dataType: 'enum', enums: numberMembers },
              ],
            };
          }
          return {
            dataType: 'enum',
            enums: literalValues,
          };
        } else if (type.isLiteral()) {
          throwUnless(
            typeof type.value == 'number' || typeof type.value == 'string',
            () => new GenerateMetadataError(`Not handled indexType, maybe ts.PseudoBigInt ${typeChecker.typeToString(type)}`, typeNode),
          );

          return {
            dataType: 'enum',
            enums: [type.value],
          };
        } else if (this.hasFlag(type, ts.TypeFlags.Never)) {
          throw new GenerateMetadataError(`TypeOperator 'keyof' on node produced a never type`, typeNode);
        } else if (this.hasFlag(type, ts.TypeFlags.TemplateLiteral)) {
          //Now assumes template literals as string
          this.current.Warn(new GenerateMetaDataWarning(`Template literals are assumed as strings`, typeNode).toString());
          return {
            dataType: 'string',
          };
        } else if (this.hasFlag(type, ts.TypeFlags.Number)) {
          return {
            dataType: 'double',
          };
        }
        const indexedTypeName = typeChecker.typeToString(typeChecker.getTypeFromTypeNode(typeNode.type));
        throw new GenerateMetadataError(`Could not determine the keys on ${indexedTypeName}`, typeNode);
      }
      case ts.SyntaxKind.ReadonlyKeyword:
        // Handle `readonly` arrays
        return new TypeResolver(typeNode.type, this.current, typeNode, this.context, this.referencer, this.enclosingDeclaration, this.isInferred).resolve();
      default:
        throw new GenerateMetadataError(`Unknown type: ${ts.SyntaxKind[typeNode.kind]}`, typeNode);
    }
  }

  private resolveIndexedAccessTypeNode(typeNode: ts.IndexedAccessTypeNode, typeChecker: ts.TypeChecker): Tsoa.Type {
    const { indexType, objectType } = typeNode;

    if ([ts.SyntaxKind.NumberKeyword, ts.SyntaxKind.StringKeyword].includes(indexType.kind)) {
      // Indexed by keyword
      const isNumberIndexType = indexType.kind === ts.SyntaxKind.NumberKeyword;
      const typeOfObjectType = this.instantiate(typeChecker.getTypeFromTypeNode(objectType));
      const type = isNumberIndexType ? typeOfObjectType.getNumberIndexType() : typeOfObjectType.getStringIndexType();
      throwUnless(type, () => new GenerateMetadataError(`Could not determine ${isNumberIndexType ? 'number' : 'string'} index on ${typeChecker.typeToString(typeOfObjectType)}`, typeNode));
      return this.printedResolver(type, typeNode, objectType).resolve();
    } else if (ts.isLiteralTypeNode(indexType) && (ts.isStringLiteral(indexType.literal) || ts.isNumericLiteral(indexType.literal))) {
      // Indexed by literal
      const hasType = (node: ts.Node | undefined): node is ts.HasType => node !== undefined && Object.prototype.hasOwnProperty.call(node, 'type');
      const symbol = typeChecker.getPropertyOfType(typeChecker.getTypeFromTypeNode(objectType), indexType.literal.text);
      throwUnless(symbol, () => new GenerateMetadataError(`Could not determine the keys on ${typeChecker.typeToString(typeChecker.getTypeFromTypeNode(objectType))}`, typeNode));
      if (hasType(symbol.valueDeclaration) && symbol.valueDeclaration.type) {
        // In `T['id']` that is the property of the constraint.
        const property = typeChecker.getPropertyOfType(this.instantiate(typeChecker.getTypeFromTypeNode(objectType)), symbol.name) ?? symbol;
        const node = hasType(property.valueDeclaration) ? property.valueDeclaration.type : undefined;
        return this.declaredResolver(node, typeChecker.getTypeOfSymbol(property), typeNode).resolve();
      }
      const declaration = this.instantiate(typeChecker.getTypeOfSymbolAtLocation(symbol, objectType));
      try {
        return this.printedResolver(declaration, typeNode, objectType).resolve();
      } catch {
        throw new GenerateMetadataError(
          `Could not determine the keys on ${typeChecker.typeToString(typeChecker.getTypeFromTypeNode(typeChecker.typeToTypeNode(declaration, undefined, ts.NodeBuilderFlags.NoTruncation)!))}`,
          typeNode,
        );
      }
    } else if (ts.isTypeOperatorNode(indexType) && indexType.operator === ts.SyntaxKind.KeyOfKeyword) {
      // Indexed by keyof typeof value
      const typeOfObjectType = ts.isParenthesizedTypeNode(objectType) ? objectType.type : objectType;
      const { type: typeOfIndexType } = indexType;
      const isSameTypeQuery = ts.isTypeQueryNode(typeOfObjectType) && ts.isTypeQueryNode(typeOfIndexType) && typeOfObjectType.exprName.getText() === typeOfIndexType.exprName.getText();
      const isSameTypeReference = ts.isTypeReferenceNode(typeOfObjectType) && ts.isTypeReferenceNode(typeOfIndexType) && typeOfObjectType.typeName.getText() === typeOfIndexType.typeName.getText();
      if (isSameTypeQuery || isSameTypeReference) {
        return this.printedResolver(this.getReferencer(), typeNode, undefined, ts.NodeBuilderFlags.InTypeAlias | ts.NodeBuilderFlags.NoTruncation).resolve();
      }
    }
    return this.resolveEvaluatedType();
  }

  /** Resolves the type the checker evaluates this node to, for syntax that is only readable through the checker. */
  private resolveEvaluatedType(): Tsoa.Type {
    const type = this.getReferencer();
    if (type.flags & ts.TypeFlags.StringLike) {
      return this.resolveStringType(type);
    }
    const site = this.enclosingDeclaration ?? (isSynthetic(this.typeNode) ? undefined : this.typeNode);
    const resolver = this.printedResolver(type, this.parentNode, site, ts.NodeBuilderFlags.NoTruncation | ts.NodeBuilderFlags.InTypeAlias);
    throwUnless(resolver.typeNode.kind !== this.typeNode.kind, () => new GenerateMetadataError(`Could not resolve ${this.current.typeChecker.typeToString(type)}`, this.typeNode));
    return resolver.resolve();
  }

  /** A string type: an enum of its literals when it has nothing else, otherwise a string. */
  private resolveStringType(type: ts.Type): Tsoa.Type {
    const members = type.isUnion() ? type.types : [type];
    if (members.every(member => member.isStringLiteral())) {
      return { dataType: 'enum', enums: members.map(member => (member as ts.StringLiteralType).value) };
    }
    throwUnless(
      members.every(member => member.flags & ts.TypeFlags.StringLike),
      () => new GenerateMetadataError(`Could not determine the type of ${this.current.typeChecker.typeToString(type)}`, this.typeNode),
    );
    return { dataType: 'string' };
  }

  /** Whether a written type name refers to the standard library or Node's types, or to nothing the checker can find. */
  private isBuiltInName(typeName: ts.Identifier): boolean {
    let symbol = isSynthetic(typeName) ? (this.referencer?.aliasSymbol ?? this.referencer?.getSymbol()) : this.current.typeChecker.getSymbolAtLocation(typeName);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
      symbol = this.current.typeChecker.getAliasedSymbol(symbol);
    }
    return (symbol?.declarations ?? []).every(declaration => {
      const file = declaration.getSourceFile();
      return this.current.isDefaultLibrary(file) || /[\\/]node_modules[\\/]@types[\\/]node[\\/]/.test(file.fileName);
    });
  }

  private resolveTypeReferenceNode(typeNode: ts.TypeReferenceNode, current: MetadataGenerator, context: Context, parentNode?: ts.Node): Tsoa.Type {
    const { typeName, typeArguments } = typeNode;

    if (typeName.kind !== ts.SyntaxKind.Identifier) {
      const isStream = typeName.right.text === 'Readable' || (typeName.right.text === 'ReadableStream' && (ts.isIdentifier(typeName.left) ? typeName.left : typeName.left.right).text === 'NodeJS');
      if (isStream && this.isBuiltInName(typeName.right)) {
        return { dataType: 'buffer' };
      }
      return this.getReferenceType(typeNode);
    }

    // A project type that reuses one of these names resolves like any other reference.
    const name = checkedBuiltInNames.has(typeName.text) && !this.isBuiltInName(typeName) ? undefined : typeName.text;
    switch (name) {
      case 'Date':
        return new DateTransformer().transform(parentNode);
      case 'Buffer':
      case 'Readable':
        return { dataType: 'buffer' };
      case 'Set':
      case 'ReadonlySet':
      case 'WeakSet':
        throw new GenerateMetadataError(`${typeName.text} has no JSON form, JSON.stringify writes it as {}. Use an array instead.`, typeNode);
      case 'Map':
      case 'ReadonlyMap':
      case 'WeakMap':
        throw new GenerateMetadataError(`${typeName.text} has no JSON form, JSON.stringify writes it as {}. Use a Record instead.`, typeNode);
      case 'Uppercase':
      case 'Lowercase':
      case 'Capitalize':
      case 'Uncapitalize':
        return this.resolveStringType(this.getReferencer());
      case 'Array':
      case 'ReadonlyArray':
        if (typeArguments && typeArguments.length === 1) {
          return {
            dataType: 'array',
            elementType: this.onlyArgumentResolver(typeArguments[0]).resolve(),
          };
        }
        break;
      case 'Promise':
        if (typeArguments && typeArguments.length === 1) {
          return this.onlyArgumentResolver(typeArguments[0]).resolve();
        }
        break;
      case 'String':
        return { dataType: 'string' };
      default:
        if (context[typeName.text]) {
          const { type, argument, context: argumentContext, isInferred } = context[typeName.text];
          return new TypeResolver(type, current, parentNode, argumentContext, argument, undefined, isInferred).resolve();
        }
    }

    return this.getReferenceType(typeNode);
  }

  private getLiteralValue(typeNode: ts.LiteralTypeNode): string | number | boolean | null {
    switch (typeNode.literal.kind) {
      case ts.SyntaxKind.TrueKeyword:
        return true;
      case ts.SyntaxKind.FalseKeyword:
        return false;
      case ts.SyntaxKind.StringLiteral:
        return typeNode.literal.text;
      case ts.SyntaxKind.NumericLiteral:
        return parseFloat(typeNode.literal.text);
      case ts.SyntaxKind.PrefixUnaryExpression:
        // make sure to only handle the MinusToken here
        throwUnless(
          (typeNode.literal as ts.PrefixUnaryExpression).operator === ts.SyntaxKind.MinusToken,
          () => new GenerateMetadataError(`Couldn't resolve literal node: ${typeNode.literal.getText()}`),
        );
        return parseFloat(typeNode.literal.getText());
      case ts.SyntaxKind.NullKeyword:
        return null;
      default:
        throwUnless(Object.prototype.hasOwnProperty.call(typeNode.literal, 'text'), () => new GenerateMetadataError(`Couldn't resolve literal node: ${typeNode.literal.getText()}`));
        return (typeNode.literal as ts.LiteralExpression).text;
    }
  }

  // Checks whether a mapped-type constraint node resolves to the string primitive via
  // lightweight context-only substitution, without invoking the full TypeResolver which
  // can cause infinite recursion on complex constraint expressions like `keyof T`.
  private isStringConstraintNode(node: ts.TypeNode, context = this.context): boolean {
    if (node.kind === ts.SyntaxKind.StringKeyword) {
      return true;
    }
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
      const bound = context[node.typeName.text];
      if (bound) {
        return this.isStringConstraintNode(bound.type, bound.context);
      }
    }
    return false;
  }

  private getDesignatedModels<T extends ts.Node>(nodes: T[], typeName: string): T[] {
    /**
     * Model is marked with '@tsoaModel', indicating that it should be the 'canonical' model used
     */
    const designatedNodes = nodes.filter(enumNode => {
      return isExistJSDocTag(enumNode, tag => tag.tagName.text === 'tsoaModel');
    });
    if (designatedNodes.length === 0) {
      return nodes;
    }

    throwUnless(designatedNodes.length === 1, () => new GenerateMetadataError(`Multiple models for ${typeName} marked with '@tsoaModel'; '@tsoaModel' should only be applied to one model.`));

    return designatedNodes;
  }

  private hasFlag(type: ts.Type | ts.Symbol | ts.Declaration, flag: ts.TypeFlags | ts.NodeFlags | ts.SymbolFlags) {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-enum-comparison
    return (type.flags & flag) === flag;
  }

  private printedResolver(type: ts.Type, parentNode: ts.Node | undefined, enclosingDeclaration?: ts.Node, flags = ts.NodeBuilderFlags.NoTruncation): TypeResolver {
    const node = this.current.typeChecker.typeToTypeNode(type, enclosingDeclaration, flags | ts.NodeBuilderFlags.AllowEmptyTuple)!;
    return new TypeResolver(node, this.current, parentNode, this.context, type, enclosingDeclaration);
  }

  /**
   * A resolver for a type node of another declaration, given the type it has here. The type parameters in the node
   * belong to that declaration, so a node that uses one, like a missing node, is replaced by the type.
   */
  private declaredResolver(node: ts.TypeNode | undefined, type: ts.Type, parentNode?: ts.Node): TypeResolver {
    const usesTypeParameter = (child: ts.Node): boolean =>
      (ts.isTypeReferenceNode(child) && this.current.typeChecker.getTypeFromTypeNode(child).isTypeParameter()) || (ts.forEachChild(child, usesTypeParameter) ?? false);
    return !node || usesTypeParameter(node) ? this.printedResolver(this.instantiate(type), parentNode) : new TypeResolver(node, this.current, parentNode);
  }

  /**
   * A resolver for a child node. A child of a printed (synthetic) node gets the type it was
   * printed from, since the checker cannot recover types from nodes without a position.
   */
  private child(node: ts.TypeNode, parentNode = this.parentNode): TypeResolver {
    this.childTypes ??= syntheticChildTypes(this.current.typeChecker, this.typeNode, this.referencer, this.enclosingDeclaration);
    return new TypeResolver(node, this.current, parentNode, this.context, this.childTypes.get(node), this.enclosingDeclaration, this.isInferred);
  }

  /** The type with its type parameters replaced by their arguments, so `Partial<T>` in a `Page<User>` is `Partial<User>`. */
  public instantiate(type: ts.Type, context = this.context): ts.Type {
    const bindings = Object.values(context).filter(({ argument }) => argument);
    if (!bindings.length) {
      return type;
    }
    // The checker only instantiates types on its own. It does so for a parameter's default, so the type goes in as one.
    const typeChecker = this.current.typeChecker as unknown as {
      fillMissingTypeArguments(args: ts.Type[], parameters: Array<ts.Type | { default: ts.Type }>, minArgumentCount: number, isJavaScript: boolean): ts.Type[];
    };
    const typeArguments = bindings.map(({ argument }) => argument!);
    return typeChecker.fillMissingTypeArguments(typeArguments, [...bindings.map(({ parameter }) => parameter), { default: type }], bindings.length, false)[bindings.length];
  }

  private typeArgumentsOf(type: ts.Type): readonly ts.Type[] | undefined {
    const isReference = (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference;
    return type.aliasTypeArguments ?? (isReference ? this.current.typeChecker.getTypeArguments(type as ts.TypeReference) : undefined);
  }

  /** A resolver for the only argument of a Promise or an Array. */
  private onlyArgumentResolver(argument: ts.TypeNode): TypeResolver {
    const type = isSynthetic(argument) && this.referencer ? this.typeArgumentsOf(this.referencer)?.[0] : undefined;
    return new TypeResolver(argument, this.current, this.parentNode, this.context, type, undefined, this.isInferred);
  }

  private getReferencer(): ts.Type {
    const referencer = this.checkedType(this.typeNode);
    if (referencer) {
      return referencer;
    }
    throw new GenerateMetadataError(`Can not succeeded to calculate referencer type.`, this.typeNode);
  }

  /** The checker's type for this resolver's node or one it reads from a declaration. */
  private checkedType(node: ts.TypeNode, context = this.context): ts.Type | undefined {
    const type = (node === this.typeNode && this.referencer) || (isSynthetic(node) ? undefined : this.current.typeChecker.getTypeFromTypeNode(node));
    return type && this.instantiate(type, context);
  }

  private static typeReferenceToEntityName(node: ts.TypeReferenceType): ts.EntityName {
    if (ts.isTypeReferenceNode(node)) {
      return node.typeName;
    } else if (ts.isExpressionWithTypeArguments(node)) {
      return node.expression as ts.EntityName;
    }
    throw new GenerateMetadataError(`Can't resolve Reference type.`);
  }

  /** The two sides of a dotted name. In a heritage clause, `N.B` is a property access. */
  private static splitName(name: ts.QualifiedName | ts.PropertyAccessEntityNameExpression): { left: ts.EntityNameOrEntityNameExpression; right: ts.Identifier } {
    return ts.isPropertyAccessExpression(name) ? { left: name.expression, right: name.name } : name;
  }

  //Generates type name for type references
  private calcRefTypeName(type: ts.EntityNameOrEntityNameExpression): string {
    const getEntityName = (type: ts.EntityNameOrEntityNameExpression): string => {
      if (ts.isIdentifier(type)) {
        return type.text;
      }
      const { left, right } = TypeResolver.splitName(type);
      return `${getEntityName(left)}.${right.text}`;
    };

    let name = getEntityName(type);
    if (this.context[name]) {
      //resolve name only interesting if entity is not qualifiedName
      name = this.context[name].name; //Not needed to check unicity, because generic parameters are checked previously
    } else {
      const declarations = this.getModelTypeDeclarations(type);

      // Handle cases where declarations is empty (e.g., inline object types in generics)
      if (!declarations || declarations.length === 0) {
        // Check if this is a simple identifier (like Date, String, etc.)
        if (ts.isIdentifier(type)) {
          // For simple identifiers, just return the name
          return type.text;
        }

        // For inline object types, we should use the resolve method to get the proper type
        // This will handle TypeLiteralNode, UnionTypeNode, etc. properly
        // Note: We need to cast to TypeNode since EntityName can be Identifier or QualifiedName
        const typeNode = type as unknown as ts.TypeNode;
        const resolvedType = new TypeResolver(typeNode, this.current, this.parentNode, this.context).resolve();

        // Generate a deterministic name for this inline type based on its structure
        const typeName = this.calcTypeName(typeNode);
        const sanitizedName = typeName
          .replace(/[^A-Za-z0-9]/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_|_$/g, '');

        const uniqueName = `Inline_${sanitizedName}`;

        // Add to reference types so it can be properly serialized
        // We need to create a proper ReferenceType object
        const referenceType: Tsoa.ReferenceType = {
          dataType: 'refAlias',
          isTypeExpression: true,
          refName: uniqueName,
          type: resolvedType,
          validators: {},
          deprecated: false,
        };

        this.current.AddReferenceType(referenceType);

        return uniqueName;
      }

      //Two possible solutions for recognizing different types:
      // - Add declaration positions into type names (In an order).
      //    - It accepts multiple types with same name, if the code compiles, there would be no conflicts in the type names
      //    - Clear namespaces from type names.
      //    - Horrible changes can be in the routes.ts in case of teamwork,
      //        because source files have paths in the computer where data generation runs.
      // - Use fully namespaced names
      //    - Conflicts can be recognized because of the declarations
      //
      // The second was implemented, it not changes the usual type name formats.

      const oneDeclaration = declarations[0]; //Every declarations should be in the same namespace hierarchy
      const identifiers = name.split('.');
      if (oneDeclaration && ts.isEnumMember(oneDeclaration)) {
        name = identifiers.slice(identifiers.length - 2).join('.');
      } else {
        name = identifiers.slice(identifiers.length - 1).join('.');
      }

      let actNode = oneDeclaration.parent;
      let isFirst = true;
      const isGlobalDeclaration = (mod: ts.ModuleDeclaration) => mod.name.kind === ts.SyntaxKind.Identifier && mod.name.text === 'global';

      while (!ts.isSourceFile(actNode)) {
        if (ts.isBlock(actNode)) {
          break;
        }
        if (!(isFirst && ts.isEnumDeclaration(actNode)) && !ts.isModuleBlock(actNode)) {
          throwUnless(ts.isModuleDeclaration(actNode), () => new GenerateMetadataError(`This node kind is unknown: ${actNode.kind}`, type));

          if (!isGlobalDeclaration(actNode)) {
            const moduleName = actNode.name.text;
            name = `${moduleName}.${name}`;
          }
        }
        isFirst = false;
        actNode = actNode.parent;
      }

      const declarationPositions = declarations.map(declaration => ({
        fileName: declaration.getSourceFile().fileName,
        pos: declaration.pos,
      }));
      this.current.CheckModelUnicity(name, declarationPositions);
    }
    return name;
  }

  private calcMemberJsDocProperties(arg: ts.PropertySignature): string {
    const def = TypeResolver.getDefault(arg, this.current.typeChecker);
    const isDeprecated = isExistJSDocTag(arg, tag => tag.tagName.text === 'deprecated') || isDecorator(arg, identifier => identifier.text === 'Deprecated');

    const symbol = this.getSymbolAtLocation(arg.name as ts.Node);
    const comments = symbol ? symbol.getDocumentationComment(this.current.typeChecker) : [];
    const description = comments.length ? ts.displayPartsToString(comments) : undefined;

    const validators = getPropertyValidators(arg);
    const format = this.getNodeFormat(arg);
    const example = this.getNodeExample(arg);
    const extensions = this.getNodeExtension(arg);
    const isIgnored = getJSDocTagNames(arg).some(tag => tag === 'ignore');

    const jsonObj = {
      default: def,
      description,
      validators: validators && Object.keys(validators).length ? validators : undefined,
      format,
      example: example !== undefined ? example : undefined,
      extensions: extensions.length ? extensions : undefined,
      deprecated: isDeprecated ? true : undefined,
      ignored: isIgnored ? true : undefined,
    };
    const keys: Array<keyof typeof jsonObj> = Object.keys(jsonObj) as any;
    for (const key of keys) {
      if (jsonObj[key] === undefined) {
        delete jsonObj[key];
      }
    }
    if (Object.keys(jsonObj).length) {
      return JSON.stringify(jsonObj);
    }
    return '';
  }

  //Generates type name for type references
  private calcTypeName(arg: ts.TypeNode): string {
    if (ts.isLiteralTypeNode(arg)) {
      const literalValue = this.getLiteralValue(arg);
      if (typeof literalValue == 'string') {
        return `'${literalValue}'`;
      }
      if (literalValue === null) {
        return 'null';
      }
      if (typeof literalValue === 'boolean') {
        return literalValue === true ? 'true' : 'false';
      }
      return `${literalValue}`;
    }
    const resolvedType = PrimitiveTransformer.resolveKindToPrimitive(arg.kind);
    if (resolvedType) {
      return resolvedType;
    }
    if (ts.isTypeReferenceNode(arg) || ts.isExpressionWithTypeArguments(arg)) {
      return this.calcTypeReferenceTypeName(arg)[1];
    } else if (ts.isTypeLiteralNode(arg)) {
      const members = arg.members.map(member => {
        if (ts.isPropertySignature(member)) {
          const name = (member.name as ts.Identifier).text;
          const typeText = this.calcTypeName(member.type as ts.TypeNode);
          return `"${name}"${member.questionToken ? '?' : ''}${this.calcMemberJsDocProperties(member)}: ${typeText}`;
        } else if (ts.isIndexSignatureDeclaration(member)) {
          throwUnless(member.parameters.length === 1, () => new GenerateMetadataError(`Index signature parameters length != 1`, member));

          const indexType = member.parameters[0];
          throwUnless(
            // now we can't reach this part of code
            ts.isParameter(indexType),
            () => new GenerateMetadataError(`indexSignature declaration parameter kind is not SyntaxKind.Parameter`, indexType),
          );
          throwUnless(!indexType.questionToken, () => new GenerateMetadataError(`Question token has found for an indexSignature declaration`, indexType));

          const typeText = this.calcTypeName(member.type);
          const indexName = (indexType.name as ts.Identifier).text;
          const indexTypeText = this.calcTypeName(indexType.type as ts.TypeNode);
          return `["${indexName}": ${indexTypeText}]: ${typeText}`;
        }
        throw new GenerateMetadataError(`Unhandled member kind has found: ${member.kind}`, member);
      });
      return `{${members.join('; ')}}`;
    } else if (ts.isArrayTypeNode(arg)) {
      const typeName = this.calcTypeName(arg.elementType);
      return `${typeName}[]`;
    } else if (ts.isIntersectionTypeNode(arg)) {
      const memberTypeNames = arg.types.map(type => this.calcTypeName(type));
      return memberTypeNames.join(' & ');
    } else if (ts.isUnionTypeNode(arg)) {
      const memberTypeNames = arg.types.map(type => this.calcTypeName(type));
      return memberTypeNames.join(' | ');
    } else if (ts.isTypeOperatorNode(arg)) {
      const subTypeName = this.calcTypeName(arg.type);
      if (arg.operator === ts.SyntaxKind.KeyOfKeyword) {
        return `keyof ${subTypeName}`;
      } else if (arg.operator === ts.SyntaxKind.ReadonlyKeyword) {
        return `readonly ${subTypeName}`;
      }
      throw new GenerateMetadataError(`Unknown keyword has found: ${arg.operator}`, arg);
    } else if (ts.isTypeQueryNode(arg)) {
      const subTypeName = this.calcRefTypeName(arg.exprName);
      return `typeof ${subTypeName}`;
    } else if (ts.isIndexedAccessTypeNode(arg)) {
      const objectTypeName = this.calcTypeName(arg.objectType);
      const indexTypeName = this.calcTypeName(arg.indexType);
      return `${objectTypeName}[${indexTypeName}]`;
    } else if (arg.kind === ts.SyntaxKind.UnknownKeyword) {
      return 'unknown';
    } else if (arg.kind === ts.SyntaxKind.AnyKeyword) {
      return 'any';
    } else if (arg.kind === ts.SyntaxKind.NeverKeyword) {
      return 'never';
    } else if (ts.isConditionalTypeNode(arg)) {
      const checkTypeName = this.calcTypeName(arg.checkType);
      const extendsTypeName = this.calcTypeName(arg.extendsType);
      const trueTypeName = this.calcTypeName(arg.trueType);
      const falseTypeName = this.calcTypeName(arg.falseType);
      return `${checkTypeName} extends ${extendsTypeName} ? ${trueTypeName} : ${falseTypeName}`;
    } else if (ts.isParenthesizedTypeNode(arg)) {
      const internalTypeName = this.calcTypeName(arg.type);
      return `(${internalTypeName})`; //Parentheses are not really interesting. The type name generation adds parentheses for the clarity
    } else if (ts.isTupleTypeNode(arg)) {
      // Brackets would read as an index signature in the model name.
      return `_${arg.elements.map(element => this.calcTypeName(element)).join(', ')}_`;
    } else if (ts.isNamedTupleMember(arg)) {
      return `${arg.dotDotDotToken ? '...' : ''}${arg.name.text}${arg.questionToken ? '?' : ''}: ${this.calcTypeName(arg.type)}`;
    } else if (ts.isOptionalTypeNode(arg)) {
      return `${this.calcTypeName(arg.type)}?`;
    } else if (ts.isRestTypeNode(arg)) {
      return `...${this.calcTypeName(arg.type)}`;
    } else if (ts.isTemplateLiteralTypeNode(arg)) {
      return `${arg.head.text}${arg.templateSpans.map(span => `_${this.calcTypeName(span.type)}_${span.literal.text}`).join('')}`;
    }

    const warning = new GenerateMetaDataWarning(`This kind (${arg.kind}) is unhandled, so the type will be any, and no type conflict checks will made`, arg);

    this.current.Warn(warning.toString());
    return 'any';
  }

  //Generates type name for type references
  private calcTypeReferenceTypeName(node: ts.TypeReferenceType): [ts.EntityName, string] {
    const type = TypeResolver.typeReferenceToEntityName(node);
    const refTypeName = this.calcRefTypeName(type);
    if (Array.isArray(node.typeArguments)) {
      // Add typeArguments for Synthetic nodes (e.g. Record<> in TestClassModel.indexedResponse)
      const argumentsString = node.typeArguments.map(type => this.calcTypeName(type));
      return [type, `${refTypeName}<${argumentsString.join(', ')}>`];
    }
    return [type, refTypeName];
  }

  private getReferenceType(node: ts.TypeReferenceType, addToRefTypeMap = true): Tsoa.ReferenceType {
    const [type, name] = this.calcTypeReferenceTypeName(node);
    const refTypeName = this.getRefTypeName(name);
    this.current.CheckExpressionUnicity(refTypeName, name);

    const referencer = this.checkedType(node);
    this.context = this.typeArgumentsToContext(node, type, referencer);

    const calcReferenceType = (): Tsoa.ReferenceType => {
      try {
        const existingType = localReferenceTypeCache[name];
        if (existingType) {
          return existingType;
        }

        if (inProgressTypes[name]) {
          return this.createCircularDependencyResolver(name, refTypeName);
        }

        inProgressTypes[name] = [];

        const declarations = this.getModelTypeDeclarations(type);
        const referenceTypes: Tsoa.ReferenceType[] = [];

        // If no declarations found, this might be a built-in type or a type that can't be resolved
        if (declarations.length === 0) {
          // For complex generic types with object literal type arguments,
          // we need to handle them differently
          throw new GenerateMetadataError(`Could not find declarations for type '${name}'. This might be a complex generic type that needs special handling.`);
        }

        for (const declaration of declarations) {
          if (ts.isTypeAliasDeclaration(declaration)) {
            referenceTypes.push(new ReferenceTransformer().transform(declaration, refTypeName, this, referencer));
          } else if (EnumTransformer.transformable(declaration)) {
            referenceTypes.push(new EnumTransformer().transform(this, declaration, refTypeName));
          } else {
            referenceTypes.push(this.getModelReference(declaration, refTypeName, referencer));
          }
        }
        const referenceType = ReferenceTransformer.merge(referenceTypes);
        if (node.typeArguments?.length) {
          referenceType.isTypeExpression = true;
        }
        this.addToLocalReferenceTypeCache(name, referenceType);
        return referenceType;
      } catch (err) {
        console.error(`There was a problem resolving type of '${name}'.`);
        throw err;
      }
    };
    const result = calcReferenceType();
    if (addToRefTypeMap) {
      this.current.AddReferenceType(result);
    }
    return result;
  }

  private addToLocalReferenceTypeCache(name: string, refType: Tsoa.ReferenceType) {
    if (inProgressTypes[name]) {
      for (const fn of inProgressTypes[name]) {
        fn(refType);
      }
    }
    localReferenceTypeCache[name] = refType;

    delete inProgressTypes[name];
  }

  private getModelReference(modelType: ts.InterfaceDeclaration | ts.ClassDeclaration, refTypeName: string, referencer?: ts.Type) {
    const example = this.getNodeExample(modelType);
    const description = this.getNodeDescription(modelType);
    const deprecated = isExistJSDocTag(modelType, tag => tag.tagName.text === 'deprecated') || isDecorator(modelType, identifier => identifier.text === 'Deprecated');
    const title = this.getNodeTitle(modelType);
    const extensions = this.getNodeExtension(modelType);

    // Handle toJSON methods
    throwUnless(modelType.name, () => new GenerateMetadataError("Can't get Symbol from anonymous class", modelType));

    const typeChecker = this.current.typeChecker;
    const type = typeChecker.getTypeAtLocation(modelType.name);
    const toJSON = typeChecker.getPropertyOfType(type, 'toJSON');
    if (toJSON && toJSON.valueDeclaration && (ts.isMethodDeclaration(toJSON.valueDeclaration) || ts.isMethodSignature(toJSON.valueDeclaration))) {
      // Reading a member of the type with its arguments resolves all of them, so only a model with a toJSON does that.
      const method = (referencer && typeChecker.getPropertyOfType(referencer, 'toJSON')) ?? toJSON;
      const [signature] = typeChecker.getSignaturesOfType(typeChecker.getTypeOfSymbol(method), ts.SignatureKind.Call);
      const type = this.declaredResolver(toJSON.valueDeclaration.type, typeChecker.getReturnTypeOfSignature(signature)).resolve();
      const referenceType: Tsoa.ReferenceType = {
        refName: refTypeName,
        dataType: 'refAlias',
        description,
        type,
        validators: {},
        deprecated,
        ...(example !== undefined && { example }),
        ...(title && { title }),
        ...(extensions.length && { extensions }),
      };
      return referenceType;
    }

    const properties = new PropertyTransformer().transform(this, modelType);
    const additionalProperties = this.getModelAdditionalProperties(modelType);
    const inheritedProperties = this.getModelInheritedProperties(modelType) || [];

    const referenceType: Tsoa.ReferenceType & { properties: Tsoa.Property[] } = {
      additionalProperties,
      dataType: 'refObject',
      description,
      properties: inheritedProperties,
      refName: refTypeName,
      deprecated,
      ...(example !== undefined && { example }),
      ...(title && { title }),
      ...(extensions.length && { extensions }),
    };

    referenceType.properties = dropMiddleRepeats(referenceType.properties.concat(properties));

    return referenceType;
  }

  //Generates a name from the original type expression.
  //This function is not invertable, so it's possible, that 2 type expressions have the same refTypeName.
  private getRefTypeName(name: string): string {
    const preformattedName = name //Preformatted name handles most cases
      .replace(/<|>/g, '_')
      .replace(/\s+/g, '')
      .replace(/,/g, '.')
      .replace(/'([^']*)'/g, '$1')
      .replace(/"([^"]*)"/g, '$1')
      .replace(/&/g, '-and-')
      .replace(/\|/g, '-or-')
      .replace(/\[\]/g, '-Array')
      .replace(/{|}/g, '_') // SuccessResponse_{indexesCreated-number}_ -> SuccessResponse__indexesCreated-number__
      .replace(/([a-z_0-9]+\??):([a-z]+)/gi, '$1-$2') // SuccessResponse_indexesCreated:number_ -> SuccessResponse_indexesCreated-number_
      .replace(/;/g, '--')
      .replace(/([a-z})\]])\[([a-z]+)\]/gi, '$1-at-$2'); // Partial_SerializedDatasourceWithVersion[format]_ -> Partial_SerializedDatasourceWithVersion~format~_,

    //Safety fixes to replace all characters which are not accepted by swagger ui
    let formattedName = preformattedName.replace(/[^A-Za-z0-9\-._]/g, match => {
      return `_${match.charCodeAt(0)}_`;
    });
    formattedName = formattedName.replace(/92_r_92_n/g, '92_n'); //Windows uses \r\n, but linux uses \n.

    return formattedName;
  }

  private createCircularDependencyResolver(refName: string, refTypeName: string) {
    const referenceType = {
      dataType: 'refObject',
      refName: refTypeName,
    } as Tsoa.ReferenceType;

    inProgressTypes[refName].push(realReferenceType => {
      for (const key of Object.keys(realReferenceType)) {
        (referenceType as any)[key] = (realReferenceType as any)[key];
      }
    });
    return referenceType;
  }

  private nodeIsUsable(node: ts.Node): node is UsableDeclarationWithoutPropertySignature {
    switch (node.kind) {
      case ts.SyntaxKind.InterfaceDeclaration:
      case ts.SyntaxKind.ClassDeclaration:
      case ts.SyntaxKind.TypeAliasDeclaration:
      case ts.SyntaxKind.EnumDeclaration:
      case ts.SyntaxKind.EnumMember:
        return true;
      default:
        return false;
    }
  }

  private getModelTypeDeclarations(type: ts.EntityNameOrEntityNameExpression) {
    const { left, right } = ts.isIdentifier(type) ? { left: undefined, right: type } : TypeResolver.splitName(type);
    let typeName = right.text;

    let symbol: ts.Symbol | undefined = this.getSymbolAtLocation(type);
    if (!symbol && left) {
      const fullEnumSymbol = this.getSymbolAtLocation(left);
      symbol = fullEnumSymbol?.exports?.get(typeName as any);
    }

    // Handle built-in types that don't have declarations in user code
    if (!symbol || !symbol.getDeclarations) {
      return [];
    }

    const declarations = symbol.getDeclarations();
    if (!declarations || declarations.length === 0) {
      return [];
    }

    if ((symbol.escapedName as string) !== typeName && (symbol.escapedName as string) !== 'default') {
      typeName = symbol.escapedName as string;
    }

    let modelTypes = declarations.filter((node): node is UsableDeclarationWithoutPropertySignature => {
      return this.nodeIsUsable(node) && node.name?.getText() === typeName;
    });

    // If no usable model types found, return empty array instead of throwing
    if (modelTypes.length === 0) {
      return [];
    }

    if (modelTypes.length > 1) {
      modelTypes = this.getDesignatedModels(modelTypes, typeName);
    }

    return modelTypes.length === 1 ? [this.followReexport(modelTypes[0])] : modelTypes;
  }

  /** An alias that only forwards its parameters to an alias of the same name is that alias, e.g. zod's `type input<T> = core.input<T>`. */
  private followReexport(declaration: UsableDeclarationWithoutPropertySignature): UsableDeclarationWithoutPropertySignature {
    if (!ts.isTypeAliasDeclaration(declaration) || !ts.isTypeReferenceNode(declaration.type)) {
      return declaration;
    }
    const { typeName, typeArguments } = declaration.type;
    const parameters = declaration.typeParameters;
    const targetName = ts.isIdentifier(typeName) ? typeName.text : typeName.right.text;
    const forwards =
      !!parameters?.length &&
      typeArguments?.length === parameters.length &&
      typeArguments.every((arg, i) => ts.isTypeReferenceNode(arg) && !arg.typeArguments && ts.isIdentifier(arg.typeName) && arg.typeName.text === parameters[i].name.text);
    if (!forwards || targetName !== declaration.name.text) {
      return declaration;
    }
    const targets = this.getModelTypeDeclarations(typeName);
    return targets.length === 1 && ts.isTypeAliasDeclaration(targets[0]) && targets[0] !== declaration ? targets[0] : declaration;
  }

  private getSymbolAtLocation(type: ts.Node): ts.Symbol {
    const symbol = this.current.typeChecker.getSymbolAtLocation(type) || ((type as any).symbol as ts.Symbol);
    // resolve alias if it is an alias, otherwise take symbol directly
    return (symbol && this.hasFlag(symbol, ts.SymbolFlags.Alias) && this.current.typeChecker.getAliasedSymbol(symbol)) || symbol;
  }

  private getModelAdditionalProperties(node: UsableDeclaration) {
    if (node.kind === ts.SyntaxKind.InterfaceDeclaration) {
      const interfaceDeclaration = node;
      const indexMember = interfaceDeclaration.members.find(member => member.kind === ts.SyntaxKind.IndexSignature);
      if (!indexMember) {
        return undefined;
      }

      const indexSignatureDeclaration = indexMember as ts.IndexSignatureDeclaration;
      const indexType = new TypeResolver(indexSignatureDeclaration.parameters[0].type as ts.TypeNode, this.current, this.parentNode, this.context).resolve();
      throwUnless(indexType.dataType === 'string', () => new GenerateMetadataError(`Only string indexers are supported.`, this.typeNode));

      return new TypeResolver(indexSignatureDeclaration.type, this.current, this.parentNode, this.context).resolve();
    }

    return undefined;
  }

  private typeArgumentsToContext(type: ts.TypeReferenceNode | ts.ExpressionWithTypeArguments, targetEntity: ts.EntityName, referencer?: ts.Type): Context {
    let newContext: Context = {};

    // Handle cases where targetEntity might be an inline object type
    // Inline object types don't have declarations, so we need to handle them differently
    let declarations;
    try {
      declarations = this.getModelTypeDeclarations(targetEntity);
    } catch {
      // If we can't get declarations (e.g., inline object type),
      // we can't process type parameters, so return empty context
      return newContext;
    }

    const typeParameters = declarations[0] && 'typeParameters' in declarations[0] ? declarations[0].typeParameters : undefined;

    if (typeParameters) {
      const referencerArguments = referencer && this.typeArgumentsOf(referencer);
      for (let index = 0; index < typeParameters.length; index++) {
        const typeParameter = typeParameters[index];
        const typeArg = type.typeArguments && type.typeArguments[index];
        // Argument may be a forward reference from context
        const forwarded = typeArg && ts.isTypeReferenceNode(typeArg) && ts.isIdentifier(typeArg.typeName) ? this.context[typeArg.typeName.text] : undefined;
        const resolvedType = typeArg || typeParameter.default;
        if (!resolvedType) {
          throw new GenerateMetadataError(`Could not find a value for type parameter ${typeParameter.name.text}`, type);
        }
        // A default can only use the parameters before it.
        const context = typeArg ? this.context : newContext;

        newContext = {
          ...newContext,
          [typeParameter.name.text]: {
            ...(forwarded || {
              type: resolvedType,
              name: new TypeResolver(resolvedType, this.current, this.parentNode, context).calcTypeName(resolvedType),
              context,
              isInferred: this.isInferred,
            }),
            parameter: this.current.typeChecker.getTypeAtLocation(typeParameter),
            argument: forwarded?.argument ?? (isSynthetic(resolvedType) ? referencerArguments?.[index] : this.checkedType(resolvedType, context)),
          },
        };
      }
    }
    return newContext;
  }

  private getModelInheritedProperties(modelTypeDeclaration: Exclude<UsableDeclaration, ts.PropertySignature | ts.TypeAliasDeclaration | ts.EnumMember>): Tsoa.Property[] {
    let properties: Tsoa.Property[] = [];

    const heritageClauses = modelTypeDeclaration.heritageClauses;
    if (!heritageClauses) {
      return properties;
    }

    for (const clause of heritageClauses) {
      if (ts.isClassDeclaration(modelTypeDeclaration) && clause.token === ts.SyntaxKind.ExtendsKeyword && !this.isDeclaredClass(clause.types[0])) {
        properties = [...properties, ...this.getComputedBaseProperties(clause.types[0])];
        continue;
      }

      for (const t of clause.types) {
        // getReferenceType replaces the context with the base's
        const resetCtx = this.context;
        const referenceType = this.getReferenceType(t, false);
        if (referenceType) {
          if (referenceType.dataType === 'refEnum') {
            // since it doesn't have properties to iterate over, then we don't do anything with it
          } else if (referenceType.dataType === 'refAlias') {
            properties = [...properties, ...this.getInheritableProperties(referenceType)];
          } else if (referenceType.dataType === 'refObject') {
            (referenceType.properties || []).forEach(property => properties.push(property));
          } else {
            assertNever(referenceType);
          }
        }

        // reset subContext
        this.context = resetCtx;
      }
    }

    return properties;
  }

  private getOneOrigDeclaration(prop: ts.Symbol): ts.Declaration | undefined {
    if (prop.declarations) {
      return prop.declarations[0];
    }
    const syntheticOrigin: ts.Symbol = (prop as any).links?.syntheticOrigin;
    if (syntheticOrigin && syntheticOrigin.name === prop.name) {
      //Otherwise losts jsDoc like in intellisense
      return syntheticOrigin.declarations?.[0];
    }
    return undefined;
  }

  private isIgnoredSymbol(prop: ts.Symbol): boolean {
    // A key that is a unique symbol has no name in JSON.
    if ((prop.escapedName as string).startsWith('__@')) {
      return true;
    }
    const declaration = this.getOneOrigDeclaration(prop);
    return (
      declaration !== undefined &&
      (getJSDocTagNames(declaration).some(tag => tag === 'ignore') || (!ts.isPropertyDeclaration(declaration) && !ts.isPropertySignature(declaration) && !ts.isParameter(declaration)))
    );
  }

  private propertyOfSymbol(property: ts.Symbol, location: ts.Node, resolver?: TypeResolver): Tsoa.Property {
    const propertyType = this.current.typeChecker.getTypeOfSymbolAtLocation(property, location);

    const parent = this.getOneOrigDeclaration(property); //If there are more declarations, we need to get one of them, from where we want to recognize jsDoc
    const type = (resolver ?? this.printedResolver(propertyType, parent)).resolve();

    const required = !this.hasFlag(property, ts.SymbolFlags.Optional);

    const comments = property.getDocumentationComment(this.current.typeChecker);
    const description = comments.length ? ts.displayPartsToString(comments) : undefined;

    const initializer = (parent as any)?.initializer;
    const def = initializer ? getInitializerValue(initializer, this.current.typeChecker) : parent ? TypeResolver.getDefault(parent, this.current.typeChecker) : undefined;

    return {
      name: property.getName(),
      required,
      deprecated: parent ? isExistJSDocTag(parent, tag => tag.tagName.text === 'deprecated') || isDecorator(parent, identifier => identifier.text === 'Deprecated') : false,
      type,
      default: def,
      // validators are disjunct via types, so it is now OK.
      // if a type not changes while mapping, we need validators
      // if a type changes, then the validators will be not relevant
      validators: (parent ? getPropertyValidators(parent) : {}) || {},
      description,
      format: parent ? this.getNodeFormat(parent) : undefined,
      example: parent ? this.getNodeExample(parent) : undefined,
      extensions: parent ? this.getNodeExtension(parent) : undefined,
      title: parent ? this.getNodeTitle(parent) : undefined,
    };
  }

  /** The properties a class gets from a base that is computed by an expression, such as `mixin(Base)`. Only the checker knows them. */
  private getComputedBaseProperties(base: ts.ExpressionWithTypeArguments): Tsoa.Property[] {
    const { typeChecker } = this.current;
    const baseType = typeChecker.getTypeAtLocation(base);
    // An import that doesn't resolve is `any` too. Its properties would go missing without a word.
    if (this.hasFlag(baseType, ts.TypeFlags.Any)) {
      throw new GenerateMetadataError(`Could not determine the properties of the base class '${base.expression.getText()}'.`, base);
    }

    return typeChecker.getPropertiesOfType(baseType).flatMap(symbol => {
      const declaration = this.getOneOrigDeclaration(symbol);
      const written = declaration && (ts.isPropertyDeclaration(declaration) || ts.isPropertySignature(declaration) || ts.isParameter(declaration)) ? declaration : undefined;
      const isHidden = written && (ts.isPrivateIdentifier(written.name) || ts.getCombinedModifierFlags(written) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected));
      if (isHidden || this.isIgnoredSymbol(symbol)) {
        return [];
      }
      // The written type keeps what the checker drops, such as `null` without strictNullChecks. A type argument makes the two differ.
      const type = typeChecker.getTypeOfSymbolAtLocation(symbol, base);
      const isAsWritten = written?.type && (typeChecker.getTypeFromTypeNode(written.type) === type || this.keepsWrittenType(written.type, type));
      const property = this.propertyOfSymbol(symbol, base, isAsWritten ? new TypeResolver(written.type, this.current, written) : undefined);
      return [{ ...property, required: property.required && !(written && 'initializer' in written && written.initializer) }];
    });
  }

  /**
   * Whether a class extends a declared class, such as `B` or `N.B`. A type can share its name with a constant that holds
   * the class. The standard library declares its classes that way, and there the type describes the class.
   */
  private isDeclaredClass({ expression }: ts.ExpressionWithTypeArguments): boolean {
    return isDottedName(expression) && this.getModelTypeDeclarations(expression).some(node => ts.isClassDeclaration(node) || this.current.isDefaultLibrary(node.getSourceFile()));
  }

  /** The properties an interface or class gets from a base. An intersection gives those of all its members. */
  private getInheritableProperties(type: Tsoa.Type): Tsoa.Property[] {
    switch (type.dataType) {
      case 'refAlias':
        return this.getInheritableProperties(type.type);
      case 'refObject':
      case 'nestedObjectLiteral':
        return type.properties;
      case 'intersection': {
        const merged = new Map<string, Tsoa.Property>();
        for (const property of type.types.flatMap(member => this.getInheritableProperties(member))) {
          const other = merged.get(property.name);
          merged.set(property.name, other ? intersectProperties(other, property) : property);
        }
        return [...merged.values()];
      }
      default:
        return [];
    }
  }

  public getNodeDescription(node: UsableDeclaration | ts.PropertyDeclaration | ts.PropertyAssignment | ts.ParameterDeclaration | ts.EnumDeclaration) {
    const symbol = this.getSymbolAtLocation(node.name as ts.Node);
    if (!symbol) {
      return undefined;
    }

    /**
     * TODO: Workaround for what seems like a bug in the compiler
     * Warrants more investigation and possibly a PR against typescript
     */
    if (node.kind === ts.SyntaxKind.Parameter) {
      // TypeScript won't parse jsdoc if the flag is 4, i.e. 'Property'
      symbol.flags = 0;
    }

    const comments = symbol.getDocumentationComment(this.current.typeChecker);
    if (comments.length) {
      return ts.displayPartsToString(comments);
    }

    return undefined;
  }

  public getNodeFormat(node: ts.Node) {
    return getJSDocComment(node, 'format');
  }

  public getNodeTitle(node: ts.Node) {
    return getJSDocComment(node, 'title');
  }

  /** The JSON name of a property. A symbol key has none, since JSON drops it. */
  public getPropertyName(prop: ts.PropertySignature | ts.PropertyDeclaration | ts.ParameterDeclaration): string | undefined {
    if (!ts.isComputedPropertyName(prop.name)) {
      return (prop.name as ts.Identifier).text;
    }
    const key = isSynthetic(prop.name) ? undefined : this.current.typeChecker.getTypeAtLocation(prop.name.expression);
    if (key?.isStringLiteral() || key?.isNumberLiteral()) {
      return String(key.value);
    }
    return ts.isPropertyAccessExpression(prop.name.expression) ? getInitializerValue(prop.name.expression, this.current.typeChecker)?.toString() : undefined;
  }

  public getNodeExample(node: ts.Node) {
    const exampleJSDoc = getJSDocComment(node, 'example');
    if (exampleJSDoc) {
      return safeFromJson(exampleJSDoc);
    }

    return getNodeFirstDecoratorValue(node, this.current.typeChecker, dec => dec.text === 'Example');
  }

  public getNodeExtension(node: ts.Node) {
    const decorators = this.getDecoratorsByIdentifier(node, 'Extension');
    const extensionDecorator = getExtensions(decorators, this.current);

    const extensionComments = getJSDocComments(node, 'extension');
    const extensionJSDoc = extensionComments ? getExtensionsFromJSDocComments(extensionComments) : [];

    return extensionDecorator.concat(extensionJSDoc);
  }

  private getDecoratorsByIdentifier(node: ts.Node, id: string) {
    return getDecorators(node, identifier => identifier.text === id);
  }

  public static getDefault(node: ts.Node, typeChecker?: ts.TypeChecker) {
    const defaultStr = getJSDocComment(node, 'default');
    if (typeof defaultStr == 'string' && defaultStr !== 'undefined') {
      const text = defaultStr.trim();
      const type = typeChecker?.getTypeAtLocation(node);
      const types = type?.isUnion() ? type.types : type ? [type] : [];
      const valueTypes = types.filter(type => (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) === 0);
      const isString = valueTypes.length > 0 && valueTypes.every(type => (type.flags & ts.TypeFlags.StringLike) !== 0);
      if (isString && !['"', "'", '`'].includes(text[0]) && text !== 'null') {
        return text;
      }
      let textStartCharacter: `"` | "'" | '`' | undefined = undefined;
      const inString = () => textStartCharacter !== undefined;

      let formattedStr = '';
      for (let i = 0; i < defaultStr.length; ++i) {
        const actCharacter = defaultStr[i];
        if (inString()) {
          if (actCharacter === textStartCharacter) {
            formattedStr += '"';
            textStartCharacter = undefined;
          } else if (actCharacter === '"') {
            formattedStr += '\\"';
          } else if (actCharacter === '\\') {
            ++i;
            if (i < defaultStr.length) {
              const nextCharacter = defaultStr[i];
              if (['n', 't', 'r', 'b', 'f', '\\', '"'].includes(nextCharacter)) {
                formattedStr += '\\' + nextCharacter;
              } else if (!['v', '0'].includes(nextCharacter)) {
                //\v, \0 characters are not compatible with JSON
                formattedStr += nextCharacter;
              }
            } else {
              formattedStr += actCharacter; // this is a bug, but let the JSON parser decide how to handle it
            }
          } else {
            formattedStr += actCharacter;
          }
        } else {
          if ([`"`, "'", '`'].includes(actCharacter)) {
            textStartCharacter = actCharacter as `"` | "'" | '`';
            formattedStr += '"';
          } else if (actCharacter === '/' && i + 1 < defaultStr.length && defaultStr[i + 1] === '/') {
            i += 2;
            while (i < defaultStr.length && defaultStr[i] !== '\n') {
              ++i;
            }
          } else {
            formattedStr += actCharacter;
          }
        }
      }
      try {
        const parsed = JSON.parse(formattedStr);
        return parsed;
      } catch (err) {
        throw new GenerateMetadataError(`JSON could not parse default str: "${defaultStr}", preformatted: "${formattedStr}"\nmessage: "${((err as any)?.message as string) || '-'}"`);
      }
    }
    return undefined;
  }
}

/**
 * Every path to a shared base repeats its properties, so stacked diamonds would double the list per layer.
 * Schemas place a name at its first property and describe it by its last, so those two repeats stay.
 */
function dropMiddleRepeats(properties: Tsoa.Property[]): Tsoa.Property[] {
  const lastIndex = new Map(properties.map((property, index) => [property, index]));
  const seen = new Set<Tsoa.Property>();
  return properties.filter((property, index) => {
    const isFirst = !seen.has(property);
    seen.add(property);
    return isFirst || lastIndex.get(property) === index;
  });
}

/** A property that two members of an intersection declare. A value has to match both types. */
function intersectProperties(a: Tsoa.Property, b: Tsoa.Property): Tsoa.Property {
  return {
    ...a,
    default: a.default === undefined ? b.default : a.default,
    description: a.description ?? b.description,
    example: a.example === undefined ? b.example : a.example,
    format: a.format ?? b.format,
    required: a.required || b.required,
    type: isDeepStrictEqual(a.type, b.type) ? a.type : { dataType: 'intersection', types: [a.type, b.type] },
    validators: { ...b.validators, ...a.validators },
  };
}

/** An object type that every primitive satisfies: only optional properties and no signatures. */
function isBrand(type: ts.Type, typeChecker: ts.TypeChecker) {
  return (
    !!(type.flags & ts.TypeFlags.Object) &&
    typeChecker.getPropertiesOfType(type).every(property => property.flags & ts.SymbolFlags.Optional) &&
    typeChecker.getSignaturesOfType(type, ts.SignatureKind.Call).length === 0 &&
    typeChecker.getSignaturesOfType(type, ts.SignatureKind.Construct).length === 0 &&
    typeChecker.getIndexInfosOfType(type).length === 0
  );
}

/** Whether a spread type is an alias that is still being resolved. Until then it looks like an object. */
function isUnfinished(type: Tsoa.Type): boolean {
  return type.dataType === 'refObject' || (type.dataType === 'refAlias' && isUnfinished(type.type)) || (type.dataType === 'union' && type.types.some(isUnfinished));
}

/** A printed tuple or array with `any` for the elements that aren't a name or a primitive. */
function withoutInlineTypes(node: ts.TypeNode): ts.TypeNode {
  const isInline = (child: ts.Node) => ts.isTypeLiteralNode(child) || ts.isTupleTypeNode(child) || ts.isMappedTypeNode(child) || ts.isFunctionTypeNode(child);
  const visitElement = (child: ts.Node): ts.Node => (isInline(child) ? ts.factory.createKeywordTypeNode(ts.SyntaxKind.AnyKeyword) : ts.visitEachChild(child, visitElement, undefined));
  return ts.visitEachChild(node, visitElement, undefined);
}

/** The elements that spreading a type adds to a tuple, once for each member of a union. */
function spreadElements(type: Tsoa.Type): TupleElement[][] {
  switch (type.dataType) {
    case 'refAlias':
      return spreadElements(type.type);
    case 'union':
      return type.types.flatMap(spreadElements);
    case 'never':
      return [];
    case 'array':
      return [[{ type: type.elementType, kind: 'rest' }]];
    case 'tuple': {
      const { types, restType, minItems = types.length } = type;
      const rest: TupleElement[] = restType
        ? [{ type: restType, kind: 'rest' }, ...Array.from({ length: Math.max(0, minItems - types.length) }, () => ({ type: restType, kind: 'required' as const }))]
        : [];
      return [[...types.map((type, index) => ({ type, kind: index < minItems ? ('required' as const) : ('optional' as const) })), ...rest]];
    }
    default:
      return [[{ type, kind: 'rest' }]];
  }
}

/** A schema has no position for the elements after a rest element, so those can be any of the types from there on. */
function tupleOf(elements: TupleElement[]): Tsoa.TupleType {
  const firstRest = elements.findIndex(({ kind }) => kind === 'rest');
  const leading = firstRest === -1 ? elements : elements.slice(0, firstRest);
  const others = firstRest === -1 ? [] : elements.slice(firstRest).map(({ type }) => type);
  const restTypes = others.flatMap(type => (type.dataType === 'union' ? type.types : [type])).filter((type, index, all) => all.findIndex(other => isDeepStrictEqual(other, type)) === index);
  // As in TypeScript, an optional element before a required one has to be there too, and only the elements after the last rest or optional one are required at the end.
  const lastRequired = elements.findLastIndex(({ kind }) => kind === 'required');
  const lastOther = elements.findLastIndex(({ kind }) => kind !== 'required');
  const minItems = Math.min(leading.length, lastRequired + 1) + (others.length ? elements.length - lastOther - 1 : 0);
  return {
    dataType: 'tuple',
    types: leading.map(({ type }) => type),
    ...(minItems !== leading.length && { minItems }),
    ...(restTypes.length && { restType: restTypes.length === 1 ? restTypes[0] : { dataType: 'union', types: restTypes } }),
  };
}

function isDottedName(node: ts.Expression): node is ts.EntityNameExpression {
  return ts.isIdentifier(node) || (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name) && isDottedName(node.expression));
}

function groupBy<T, K>(items: T[], keysOf: (item: T) => readonly K[]): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    for (const key of keysOf(item)) {
      const group = groups.get(key);
      if (group) {
        group.push(item);
      } else {
        groups.set(key, [item]);
      }
    }
  }
  return groups;
}

/** The name of a type that is written as one word. */
function plainName(node: ts.TypeNode | undefined): string | undefined {
  return node && ts.isTypeReferenceNode(node) && !node.typeArguments && ts.isIdentifier(node.typeName) ? node.typeName.text : undefined;
}

/** The name under which a context binds what `T[K]` stands for. */
function memberAccess({ objectType, indexType }: ts.IndexedAccessTypeNode): string | undefined {
  const object = plainName(objectType);
  const index = plainName(indexType);
  return object && index && `${object}[${index}]`;
}

function isMemberDeclaration(node: ts.Declaration): node is MemberDeclaration {
  return (ts.isPropertySignature(node) || ts.isPropertyDeclaration(node) || ts.isParameter(node)) && !!node.type;
}

function namesType(node: ts.Node): boolean {
  return ts.isTypeReferenceNode(node) || !!ts.forEachChild(node, namesType);
}

function isNullish(node: ts.TypeNode): boolean {
  return node.kind === ts.SyntaxKind.UndefinedKeyword || (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword);
}

/** Whether a mapped type can leave a member as it is. `{ [K in keyof T]: string }` can't, even when the member is a string. */
function keepsMember({ type }: ts.MappedTypeNode): boolean {
  const givesOtherValues = (node: ts.TypeNode): boolean => {
    if (ts.isParenthesizedTypeNode(node)) {
      return givesOtherValues(node.type);
    }
    if (ts.isUnionTypeNode(node)) {
      return node.types.some(givesOtherValues);
    }
    if (ts.isConditionalTypeNode(node)) {
      return givesOtherValues(node.trueType) && givesOtherValues(node.falseType);
    }
    const isWrittenOut = ts.isToken(node) || ts.isLiteralTypeNode(node) || ts.isTemplateLiteralTypeNode(node);
    return isWrittenOut && !isNullish(node) && node.kind !== ts.SyntaxKind.NeverKeyword;
  };
  return !!type && !givesOtherValues(type);
}

/** The `T[K]` in `{ [K in keyof T]: T[K] | null }`, or undefined when the mapping does more than add null or undefined, or make an array. */
function mappedAccess({ type, typeParameter, nameType }: ts.MappedTypeNode): ts.IndexedAccessTypeNode | undefined {
  const key = typeParameter.name.text;
  const find = (node: ts.TypeNode): ts.IndexedAccessTypeNode | undefined => {
    if (ts.isIndexedAccessTypeNode(node)) {
      return plainName(node.objectType) && plainName(node.indexType) === key ? node : undefined;
    }
    if (ts.isParenthesizedTypeNode(node) || (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword)) {
      return find(node.type);
    }
    if (ts.isArrayTypeNode(node)) {
      return find(node.elementType);
    }
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName) && node.typeName.text === 'Array' && node.typeArguments?.length === 1) {
      return find(node.typeArguments[0]);
    }
    if (ts.isUnionTypeNode(node)) {
      const members = node.types.filter(member => !isNullish(member));
      return members.length === 1 ? find(members[0]) : undefined;
    }
    return undefined;
  };
  return type && !nameType ? find(type) : undefined;
}
