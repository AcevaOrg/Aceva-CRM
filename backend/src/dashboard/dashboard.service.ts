import { Injectable, Logger } from '@nestjs/common';
import type { HomeDashboardView, HomeWidgetView } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import type { RequestInfo } from '../access/decorators';
import { PermissionService } from '../access/permission.service';
import { Clock } from '../common/clock';
import { HomeWidgetRegistry, type HomeWidgetContext, type HomeWidgetProvider } from './home-widget';
import { planHome, type HomeViewer, type HomeWidgetPlan } from './rules/dashboard-gating';
import { HOME_WIDGET_ERROR_MESSAGE, HOME_WIDGET_TIMEOUT_MS, withTimeout } from './rules/widget-timeout';

/**
 * `GET /dashboard/home` (Module 12 part D; design 5.4, RECONCILIATION A.10).
 *
 *   1. WHICH widgets: the layout of the viewer's role, minus the widgets whose permission and level gate the viewer does not pass
 *      (`planHome`). A refused widget is left out: the screen cannot tell it exists. A widget whose module is not built is `unavailable`
 *      with the module's name.
 *   2. BUILD them in parallel (`Promise.allSettled`), each with a 2 second limit and the viewer as the actor, so every scope rule of the
 *      owning module applies unchanged.
 *   3. A widget that fails or is too slow is `error` with a generic sentence (never a stack trace, a message of the database or a name of a
 *      table); the others stay as they are. The call never fails because of one widget.
 *
 * No finance figure is built here (`finance_kpis` and `revenue_expense` are Module 11's own endpoints), and the payroll widget carries the
 * stage of the run only.
 */
@Injectable()
export class DashboardService {
  private readonly logger = new Logger('Dashboard');

  constructor(
    private readonly permissions: PermissionService,
    private readonly registry: HomeWidgetRegistry,
    private readonly clock: Clock,
  ) {}

  async home(actor: Actor, client: RequestInfo): Promise<HomeDashboardView> {
    const access = await this.permissions.getEffectiveAccess(actor.id);
    const viewer: HomeViewer = { roleKey: actor.roleKey, level: actor.levelNumber, permissions: access.permissions };
    const plan = planHome(viewer, { available: this.registry.availableKeys() });
    const ctx: HomeWidgetContext = { client, viewer };

    const settled = await Promise.allSettled(plan.widgets.map((w) => this.one(actor, ctx, w)));
    const widgets = settled.map((result, i): HomeWidgetView => {
      const planned = plan.widgets[i];
      if (result.status === 'fulfilled') return result.value;
      // `one` never rejects; this is only a last net, so a bug here still cannot fail the whole page.
      this.logger.error(`Widget "${planned.key}" broke outside its guard: ${describe(result.reason)}`);
      return failed(planned.key);
    });
    return { variant: plan.variant, generatedAt: this.clock.now().toISOString(), widgets };
  }

  private async one(actor: Actor, ctx: HomeWidgetContext, planned: HomeWidgetPlan): Promise<HomeWidgetView> {
    if (planned.mode === 'unavailable') {
      return { key: planned.key, state: 'unavailable', module: planned.module ?? 'another module', message: planned.message ?? 'Not available yet' };
    }
    const provider: HomeWidgetProvider | undefined = this.registry.get(planned.key);
    if (!provider) return { key: planned.key, state: 'unavailable', module: planned.module ?? 'another module', message: planned.message ?? 'Not available yet' };
    try {
      const result = await withTimeout(Promise.resolve().then(() => provider.build(actor, ctx)), HOME_WIDGET_TIMEOUT_MS);
      switch (result.state) {
        case 'ok':
          return { key: planned.key, state: 'ok', data: result.data } as HomeWidgetView;
        case 'empty':
          return { key: planned.key, state: 'empty' };
        case 'unavailable':
          return { key: planned.key, state: 'unavailable', module: result.module, message: result.message ?? `Available when ${result.module} is switched on` };
      }
    } catch (error) {
      // The reason stays in the server log (no stack, one line); the person gets the generic sentence.
      this.logger.warn(`Widget "${planned.key}" could not be built: ${describe(error)}`);
      return failed(planned.key);
    }
  }
}

function failed(key: HomeWidgetView['key']): HomeWidgetView {
  return { key, state: 'error', message: HOME_WIDGET_ERROR_MESSAGE };
}

/** One short line for the log: the kind of error and its message cut short (never the stack). */
function describe(error: unknown): string {
  const e = error as { name?: string; message?: string } | null;
  return `${e?.name ?? 'Error'}: ${String(e?.message ?? error).replace(/\s+/g, ' ').slice(0, 200)}`;
}
