// Superflat 1.21.1: bedrock -64, dirt -63..-62, grass -61; players stand at y = -60.
export const STAND = -60;
// Lanes are 64 blocks apart so no fixture's logs are within the bot's 48-block collection search of another lane.
export const laneOrigin = (lane) => ({ x: 96 + 64 * lane, z: 0 });

export const at = (o, dx, y, dz) => `${o.x + dx} ${y} ${o.z + dz}`;
export const point = (o, dx, y, dz) => ({ x: o.x + dx, y, z: o.z + dz });
export const center = (p) => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
export const forceload = (o, verb) => `forceload ${verb} ${o.x - 16} ${o.z - 16} ${o.x + 16} ${o.z + 16}`;
export const killDrops = (o) => `kill @e[type=item,x=${o.x},y=${STAND},z=${o.z},distance=..32]`;
export const resetPlayer = (bot) => [`clear ${bot}`, `effect clear ${bot}`];
export const teleport = (bot, p) => `tp ${bot} ${p.x} ${p.y} ${p.z}`;

/** The eight blocks beside a lane's start, the four sides first. */
export const around = (o) =>
  [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ].map(([dx, dz]) => point(o, dx, STAND, dz));
