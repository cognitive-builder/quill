import { main } from "./src/server/server.js";

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
