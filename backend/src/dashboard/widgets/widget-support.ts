import { Logger } from '@nestjs/common';
import type { HomeWidgetKey } from '@aceva/contracts';
import type { Actor } from '../../access/access.types';
import type { HomeWidgetContext, HomeWidgetProvider } from '../home-widget';
import { widgetAllowed } from '../rules/dashboard-gating';
import { WIDGET_DATA_SCHEMAS } from '../rules/widget-data';

const logger = new Logger('HomeWidget');

/** A widget was asked for by someone who may not have it. The service never does this; the provider refuses anyway (third line of defence). */
export class WidgetNotAllowedError extends Error {
  constructor(key: string) {
    super(`The viewer may not have the widget "${key}"`);
    this.name = 'WidgetNotAllowedError';
  }
}

/** The data of a widget did not fit its strict contract (a field that must not be there, or a wrong value). Never sent. */
export class WidgetShapeError extends Error {
  constructor(key: string, paths: string) {
    super(`The data of the widget "${key}" does not fit its contract: ${paths}`);
    this.name = 'WidgetShapeError';
  }
}

/**
 * One provider that answers `ok` with data. `build` returns the data (already in the shape of the contract: see `rules/widget-data.ts`).
 * Before it runs, the viewer is checked against the pure gate of the widget again; after it runs, the data is checked against the
 * widget's STRICT schema, so a field that is not in the contract can never leave the server.
 */
export function widget(key: HomeWidgetKey, build: (actor: Actor, ctx: HomeWidgetContext) => Promise<unknown>): HomeWidgetProvider {
  return {
    key,
    async build(actor, ctx) {
      if (!widgetAllowed(key, ctx.viewer)) throw new WidgetNotAllowedError(key);
      const data = await build(actor, ctx);
      const schema = WIDGET_DATA_SCHEMAS[key];
      if (!schema) return { state: 'ok', data };
      const parsed = schema.safeParse(data);
      if (!parsed.success) {
        // Only the places of the problems are named (never a value: a value could be a person's data).
        const paths = parsed.error.issues.slice(0, 5).map((i) => i.path.join('.') || '(root)').join(', ');
        logger.warn(`Widget "${key}" did not fit its contract at: ${paths}`);
        throw new WidgetShapeError(key, paths);
      }
      return { state: 'ok', data: parsed.data };
    },
  };
}

/** A placeholder for a module that is not built: always `unavailable`, named after the module. */
export function placeholder(key: HomeWidgetKey, module: string): HomeWidgetProvider {
  return {
    key,
    placeholder: true,
    build: () => Promise.resolve({ state: 'unavailable', module, message: `Available when ${module} is switched on` }),
  };
}
