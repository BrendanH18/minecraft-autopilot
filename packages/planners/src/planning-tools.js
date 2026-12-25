import { registerOfflineGroups } from './offline-kit.js';
import { SPATIAL_GROUPS } from './planning-spatial.js';
import { RESOURCE_GROUPS } from './planning-resources.js';
import { ANALYSIS_GROUPS } from './planning-analysis.js';
import { COORDINATION_GROUPS } from './planning-coordination.js';
import { STRUCTURE_GROUPS } from './planning-structures.js';
import { OPERATION_GROUPS } from './planning-operations.js';
import { CONSTRUCTION_GROUPS } from './planning-construction.js';
import { INFRASTRUCTURE_GROUPS } from './planning-infrastructure.js';
import { WATERWAY_GROUPS } from './planning-waterways.js';
import { STATION_GROUPS } from './planning-stations.js';

import { gardenGroups } from './planning-gardens.js';
import { crossingGroups } from './planning-crossings.js';
import { settlementGroups } from './planning-settlements.js';

import { textileGroup } from './planning-textiles.js';
import { scoreGroup } from './planning-score.js';
import { libraryGroup } from './planning-library.js';
import { muralGroup } from './planning-mural.js';

export const PLANNING_GROUPS = [...SPATIAL_GROUPS, ...RESOURCE_GROUPS, ...ANALYSIS_GROUPS, ...COORDINATION_GROUPS];

export const EXTENSION_GROUPS = [...STRUCTURE_GROUPS, ...OPERATION_GROUPS];

export const BUILD_PLANNING_GROUPS = [
  ...CONSTRUCTION_GROUPS,
  ...INFRASTRUCTURE_GROUPS,
  ...WATERWAY_GROUPS,
  ...STATION_GROUPS,
  ...gardenGroups,
  ...settlementGroups,
  ...crossingGroups,
  textileGroup,
  scoreGroup,
  libraryGroup,
  muralGroup,
];

export const ALL_PLANNING_GROUPS = [...PLANNING_GROUPS, ...EXTENSION_GROUPS, ...BUILD_PLANNING_GROUPS];

export function registerPlanningTools(program, options) {
  registerOfflineGroups(program, ALL_PLANNING_GROUPS, options);
}
