# Faster generation with tsrs

Most of generation goes to TypeScript inferring types through function bodies. Install [tsrs](https://github.com/oxc-project/tsrs) next to tsoa and the CLI uses it automatically. tsrs writes declarations for the files your controllers' types reach, and tsoa reads those instead of the sources.

```bash
pnpm add -D tsrs
```

On a project with 267 controllers and 1712 routes, this took generation from 11.2s to 4.7s and peak memory from 2.0GB to 1.0GB.

tsoa keeps reading the source of:

- files with classes or decorators, with method bodies removed
- files whose declarations hit an error, such as a type tsrs can't name
- constants that a decorator or parameter default reads
- files with JSDoc on the keys of an object in an initializer, such as a zod schema, and files whose initializers build on one, since declarations drop the JSDoc

The output can differ from a run without tsrs. Enum values and object keys can come out in another order, and an inferred return type can name an alias or expand it differently. Use tsrs everywhere you generate, so a project doesn't flip between the two. Without tsrs, or when tsrs fails, tsoa reads the sources. Set `TSOA_NATIVE=off` to turn it off.

## Cache

With tsrs installed, the CLI keeps declarations and metadata in `node_modules/.cache/tsoa` and repeats only the work that an edit can change. On an API with about 2100 routes, generating again after an edit to a method body takes 1 to 2 seconds where a full run takes 7. After an edit to a type it takes 4 seconds when few files see the type, and as long as a full run when many do.

An edited file's declarations are emitted again. If they come out the same, nothing else is. If they differ, so are those of the files that can see them, which is the rule TypeScript's own incremental builds use. tsoa then compares everything the checker would read with the last run, and resolves types again only when something differs.

Every run compares the contents of all the files it depends on, so changing a file's times can't hide an edit. A file with an import that tsoa can't follow counts as affected by every change.

These start over from nothing:

- another version of tsoa, TypeScript, tsrs or Node, or another time zone
- a change to the tsconfig or one it extends, or to tsoa settings that affect metadata
- a source file added or removed
- a change to a dependency's types, a `package.json` or a lockfile

Metadata isn't kept when it holds the time of the run, such as `new Date()` in an example, or when a file changed during the run.

Set `TSOA_CACHE=off` to turn the cache off. Delete the directory to clear it. In CI it only helps when the job keeps `node_modules/.cache` between runs.
