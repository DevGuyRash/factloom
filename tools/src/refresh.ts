// Called only by startup, under the checkout lock. All diagnostics belong on stderr of the outer command.
import { automaticUpdate } from "./commands/update.ts";
automaticUpdate();
