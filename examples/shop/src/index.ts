import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";
import { shopApp } from "./shop.wiring";

export { shopApp };

if (import.meta.main) {
  if (process.argv[2] === "mcp") await serveMcp(shopApp);
  else process.exit(await serveCli(shopApp));
}
