import { Get, Route } from '@iffa/tsoa-runtime';

interface Base {
  /** From the base. */
  id?: string;
}

interface Plain extends Base {}
interface Documented extends Base {
  /** From the override. */
  id?: string;
}
interface AlsoPlain extends Base {}

/** Reaches the `id` of `Base` before and after the one `Documented` declares. */
export interface Overridden extends Plain, Documented, AlsoPlain {}

interface Left1 extends Base {}
interface Right1 extends Base {}
interface Layer1 extends Left1, Right1 {}
interface Left2 extends Layer1 {}
interface Right2 extends Layer1 {}
interface Layer2 extends Left2, Right2 {}
interface Left3 extends Layer2 {}
interface Right3 extends Layer2 {}
interface Layer3 extends Left3, Right3 {}
interface Left4 extends Layer3 {}
interface Right4 extends Layer3 {}
interface Layer4 extends Left4, Right4 {}
interface Left5 extends Layer4 {}
interface Right5 extends Layer4 {}
interface Layer5 extends Left5, Right5 {}
interface Left6 extends Layer5 {}
interface Right6 extends Layer5 {}
interface Layer6 extends Left6, Right6 {}
interface Left7 extends Layer6 {}
interface Right7 extends Layer6 {}
interface Layer7 extends Left7, Right7 {}
interface Left8 extends Layer7 {}
interface Right8 extends Layer7 {}
interface Layer8 extends Left8, Right8 {}
interface Left9 extends Layer8 {}
interface Right9 extends Layer8 {}
interface Layer9 extends Left9, Right9 {}
interface Left10 extends Layer9 {}
interface Right10 extends Layer9 {}
interface Layer10 extends Left10, Right10 {}

@Route('Diamonds')
export class DiamondInheritanceController {
  @Get()
  public get(): { overridden: Overridden; layered: Layer10 } {
    return { overridden: {}, layered: {} };
  }
}
