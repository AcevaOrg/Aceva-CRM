import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '../access/decorators';
import { AccountsService } from './accounts.service';

/**
 * The Employee accounts screen. The accounts are created by the Director (POST /employees); this only shows where each one
 * stands. The path is /login-accounts because /accounts is the finance chart of accounts (Module 9).
 */
@ApiTags('login-accounts')
@Controller('login-accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  @RequirePermission('people.view_personal')
  @ApiOperation({
    summary:
      'Login accounts of everyone (also those who left): new (nobody signed in yet), active, locked or disabled, two-step login, last sign-in, who created it. The Director and the CEO / Founder / Owner. Never any password.',
  })
  list() {
    return this.accounts.list();
  }
}
