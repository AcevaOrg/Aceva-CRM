import { Injectable } from '@nestjs/common';
import type { HomeWidgetKey } from '@aceva/contracts';
import type { Actor } from '../access/access.types';
import type { RequestInfo } from '../access/decorators';
import type { HomeViewer } from './rules/dashboard-gating';

/**
 * The widgets of the Home dashboard are built by providers, found in one registry (the same idea as `ApprovalsInbox.register`).
 *
 * `GET /dashboard/home` first decides WHICH widgets the viewer gets (the layout of the role, then the permission and level gate of each
 * widget: `rules/dashboard-gating.ts`) and only then asks the provider of each one to build it, with the viewer as the actor, so every
 * scope rule of the owning module applies unchanged. A module that is not built yet registers nothing (or a `placeholder`); a later
 * module registers its real provider under the same key.
 */

/** What a provider answers. A provider never answers `error`: a provider that throws (or is too slow) becomes `error` in the service. */
export type HomeWidgetResult =
  | { state: 'ok'; data: unknown }
  /** Nothing to show (the screen's empty text). */
  | { state: 'empty' }
  /** The owning module is not built (or not registered yet). */
  | { state: 'unavailable'; module: string; message?: string };

/** What a provider is given besides the viewer: the client address (check-in needs it) and the permissions the service already loaded. */
export interface HomeWidgetContext {
  client: RequestInfo;
  viewer: HomeViewer;
}

export interface HomeWidgetProvider {
  readonly key: HomeWidgetKey;
  /** True for a placeholder of a module that is not built: the widget is always `unavailable` and `build` is never needed. */
  readonly placeholder?: boolean;
  build(actor: Actor, ctx: HomeWidgetContext): Promise<HomeWidgetResult>;
}

/**
 * The providers by widget key. A placeholder is replaced by a real provider of the same key; two real providers for one key is a
 * programming mistake and throws at start-up. `replace` (tests, and a module that takes over a key at run time) hands back a function
 * that puts the previous provider back.
 */
@Injectable()
export class HomeWidgetRegistry {
  private readonly providers = new Map<HomeWidgetKey, HomeWidgetProvider>();

  register(provider: HomeWidgetProvider): void {
    const existing = this.providers.get(provider.key);
    if (existing && !existing.placeholder) throw new Error(`Home widget "${provider.key}" already has a provider`);
    this.providers.set(provider.key, provider);
  }

  replace(provider: HomeWidgetProvider): () => void {
    const previous = this.providers.get(provider.key);
    this.providers.set(provider.key, provider);
    return () => {
      if (previous) this.providers.set(provider.key, previous);
      else this.providers.delete(provider.key);
    };
  }

  get(key: HomeWidgetKey): HomeWidgetProvider | undefined {
    return this.providers.get(key);
  }

  /** The keys that have a real (not placeholder) provider: the ones the service builds; every other key is answered as `unavailable`. */
  availableKeys(): ReadonlySet<string> {
    return new Set([...this.providers.values()].filter((p) => !p.placeholder).map((p) => p.key));
  }

  keys(): HomeWidgetKey[] {
    return [...this.providers.keys()];
  }
}
