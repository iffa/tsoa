import { Controller, Get, Route } from '@iffa/tsoa-runtime';

export class Account {
  #secret = 'default secret';
  #sessions = new Map<string, string>();
  name = '';

  public describe(): string {
    return `${this.name} ${this.#secret} ${this.#sessions.size}`;
  }
}
export class AdminAccount extends Account {
  #level = 1;
  role = '';

  public rank(): number {
    return this.#level;
  }
}

@Route('PrivateFields')
export class PrivateFieldsController extends Controller {
  @Get()
  public async get(): Promise<AdminAccount> {
    return new AdminAccount();
  }

  @Get('Partial')
  public async partial(): Promise<Partial<AdminAccount>> {
    return {};
  }
}
