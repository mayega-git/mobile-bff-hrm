import type { Lot4Registrar } from './lot4-common.js';
import { registerLot4Proxy } from './lot4-proxy.routes.js';
import { registerLot4Self } from './lot4-self.routes.js';
import { registerLot4Team } from './lot4-team.routes.js';

/** Manager, employee and occupational physician endpoints. */
export const registerLot4Routes: Lot4Registrar = (app, deps) => {
  registerLot4Self(app, deps);
  registerLot4Team(app, deps);
  registerLot4Proxy(app, deps);
};
