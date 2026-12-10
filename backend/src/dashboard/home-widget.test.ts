import { describe, expect, it } from 'vitest';
import { HomeWidgetRegistry, type HomeWidgetProvider } from './home-widget';
import { placeholder } from './widgets/widget-support';
import { placeholderWidgets } from './widgets/placeholder-widgets';
import { HOME_PLACEHOLDER_MODULES } from '@aceva/contracts';
import { PLACEHOLDER_WIDGETS, WIDGET_MODULE } from './rules/dashboard-gating';

const real = (key: HomeWidgetProvider['key']): HomeWidgetProvider => ({ key, build: () => Promise.resolve({ state: 'ok', data: {} }) });

describe('the widget registry', () => {
  it('a real provider is available, a placeholder is not', () => {
    const r = new HomeWidgetRegistry();
    r.register(real('check_in'));
    r.register(placeholder('billing', 'Module 13'));
    expect([...r.availableKeys()]).toEqual(['check_in']);
    expect(r.keys().sort()).toEqual(['billing', 'check_in']);
  });

  it('a real provider replaces a placeholder of the same key; two real providers of one key are refused', () => {
    const r = new HomeWidgetRegistry();
    r.register(placeholder('billing', 'Module 13'));
    r.register(real('billing'));
    expect(r.availableKeys().has('billing')).toBe(true);
    expect(() => r.register(real('billing'))).toThrow(/already has a provider/);
  });

  it('replace() swaps a provider for a test and hands back the way to restore it', () => {
    const r = new HomeWidgetRegistry();
    const first = real('my_tasks');
    r.register(first);
    const restore = r.replace(real('my_tasks'));
    expect(r.get('my_tasks')).not.toBe(first);
    restore();
    expect(r.get('my_tasks')).toBe(first);
    const restoreNew = r.replace(real('team_kpis'));
    expect(r.get('team_kpis')).toBeDefined();
    restoreNew();
    expect(r.get('team_kpis')).toBeUndefined();
  });
});

describe('the placeholders', () => {
  it('are exactly the widgets of modules that are not built, with the module of the contract and of the rules', () => {
    const providers = placeholderWidgets();
    expect(providers.map((p) => p.key).sort()).toEqual([...PLACEHOLDER_WIDGETS].sort());
    expect(providers.map((p) => p.key).sort()).toEqual(Object.keys(HOME_PLACEHOLDER_MODULES).sort());
    for (const p of providers) {
      expect(p.placeholder).toBe(true);
      expect(HOME_PLACEHOLDER_MODULES[p.key as keyof typeof HOME_PLACEHOLDER_MODULES]).toBe(WIDGET_MODULE[p.key]);
    }
  });

  it('answer unavailable with the module name', async () => {
    const answer = await placeholder('meetings', 'Module 14').build({} as never, {} as never);
    expect(answer).toEqual({ state: 'unavailable', module: 'Module 14', message: 'Available when Module 14 is switched on' });
  });
});
