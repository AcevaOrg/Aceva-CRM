import { Global, Module } from '@nestjs/common';
import { setCompanyDayFrom } from '../common/pakistan-time';
import { Env, loadEnv } from './env';

export const ENV = Symbol('ENV');

/** Makes the validated environment available everywhere with @Inject(ENV). */
@Global()
@Module({
  providers: [
    {
      provide: ENV,
      useFactory: (): Env => {
        const env = loadEnv();
        setCompanyDayFrom(env.COMPANY_DAY_FROM ?? null); // when the 2:00 AM company day starts (see env.ts)
        return env;
      },
    },
  ],
  exports: [ENV],
})
export class ConfigModule {}
