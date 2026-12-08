import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";
import { shopApp } from "./shop.wire";

export { shopApp } from "./shop.wire";

if (import.meta.main) {
  if (process.argv[2] === "mcp") await serveMcp(shopApp);
  else process.exit(await serveCli(shopApp));
}
