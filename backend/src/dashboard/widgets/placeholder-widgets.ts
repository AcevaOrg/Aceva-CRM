import type { HomeWidgetProvider } from '../home-widget';
import { placeholder } from './widget-support';

/**
 * The widgets of modules that are not built yet. Each answers `unavailable` with the module's name ("Available when Module 14 is
 * switched on"), never an error. When a module is built it registers its real provider under the same key and replaces the placeholder.
 * (The key lists and the module names are the same as `HOME_PLACEHOLDER_MODULES` of the contracts and `PLACEHOLDER_WIDGETS` of the rules.)
 */
export function placeholderWidgets(): HomeWidgetProvider[] {
  return [
    placeholder('billing', 'Module 13'),
    placeholder('announcements', 'Module 14'),
    placeholder('meetings', 'Module 14'),
    placeholder('my_sales_day', 'Module 15'),
    placeholder('pipeline', 'Module 15'),
  ];
}
