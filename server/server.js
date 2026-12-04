import app from "./app.js";
import { env, connectDB } from "./src/config/index.js";
import logger from "./src/utils/logger.js";

const startServer = async () => {
  try {
    // 1. Establish database connection
    await connectDB();

    // Recover persisted Faculty Work Agent runs and start Automatic AI Evaluation Agent after MongoDB is available.
    const { resumeInterruptedWorkAgentRuns, recoverAndStartAutoAgent } = await import("./src/services/workAgent.service.js");
    const recoveredRuns = await resumeInterruptedWorkAgentRuns();
    logger.info(`[WorkAgent] Startup recovery checked ${recoveredRuns} active run(s).`);
    if (process.env.DISABLE_AUTO_AGENT !== "true") {
      const autoRecovered = await recoverAndStartAutoAgent();
      logger.info(`[AutoAgent] Automatic AI Evaluation Agent initialized (${autoRecovered} recovered/enqueued).`);
    } else {
      logger.info("[AutoAgent] Automatic background scan disabled (DISABLE_AUTO_AGENT=true).");
    }

    // Recover interrupted Faculty AI Agent module tasks after MongoDB is available.
    const { recoverInterruptedAiAgentTasks } = await import("./src/services/aiAgent.service.js");
    const aiAgentRecovered = await recoverInterruptedAiAgentTasks();
    logger.info(`[AiAgent] Startup recovery checked ${aiAgentRecovered} pending/processing task(s).`);

    // 2. Start Express Listener on 0.0.0.0:3000
    const server = app.listen(env.PORT, "0.0.0.0", () => {
      logger.info(`[Server] Ecosystem up running successfully in "${env.NODE_ENV}" environment.`);
      logger.info(`[Server] Live dashboard endpoints ready at http://0.0.0.0:${env.PORT}`);
      // eslint-disable-next-line no-console
      console.log("\n========================================================");
      // eslint-disable-next-line no-console
      console.log(`[Server] Running successfully on http://0.0.0.0:${env.PORT}`);
      // eslint-disable-next-line no-console
      console.log(`[Server] Environment: ${env.NODE_ENV}`);
      // eslint-disable-next-line no-console
      console.log(`[Server] API Base URL: http://0.0.0.0:${env.PORT}/api/v1`);
      // eslint-disable-next-line no-console
      console.log("========================================================\n");
    });

    // Handle system shutdown signals gracefully
    const gracefullyShutdown = (signal) => {
      logger.info(`Received ${signal}. Shutting down application gracefully.`);
      server.close(() => {
        logger.info("HTTP Server closed.");
        process.exit(0);
      });
    };

    process.on("SIGTERM", () => gracefullyShutdown("SIGTERM"));
    process.on("SIGINT", () => gracefullyShutdown("SIGINT"));
  } catch (error) {
    logger.error(`[Server Crash] Failed to boot: ${error.message}`);
    process.exit(1);
  }
};

startServer();
