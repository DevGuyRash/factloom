// Keep shared path checks outside startup.ts. An activation can still have the previous
// version of startup.ts cached when it loads newly installed commands.
import { realpathSync } from "node:fs";

export const sameCheckout = (root: string, engine: string) => realpathSync.native(root) === realpathSync.native(engine);
