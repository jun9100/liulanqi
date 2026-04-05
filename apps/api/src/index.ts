import { logger } from "@liulanqi/logger";
import { config } from "@liulanqi/config";
import { createApiServer } from "./server.js";

const server = createApiServer();

server.listen(config.port, () => {
  logger.info("api server started", { port: config.port });
});
