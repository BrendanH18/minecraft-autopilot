import { SERIES_SPECS, registerSeries } from './evidence-series-common.js';
export const VITALS_SERIES_COMMANDS = SERIES_SPECS.map(([name, args, description]) => [
  `${name} <field>${args} <files...>`,
  description,
]);
export const registerVitalsSeriesTools = (program, context) =>
  registerSeries(program, 'vitals-series', 'vitals', VITALS_SERIES_COMMANDS, context);
