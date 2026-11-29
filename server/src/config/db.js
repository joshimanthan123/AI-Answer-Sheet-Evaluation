import mongoose from "mongoose";
import env from "./env.js";

mongoose.set("bufferCommands", false); // CRITICAL: fail fast, don't hang when MongoDB is offline

// Custom state tracking to allow system to run even if MongoDB server is absent
export let databaseState = "Disconnected";

const connectDB = async () => {
  if (mongoose.connection.readyState >= 1) return;

  try {
    const conn = await mongoose.connect(env.MONGODB_URI, {
      serverSelectionTimeoutMS: 800, // Fail fast if local MongoDB is not running
    });
    databaseState = "Connected";
    // eslint-disable-next-line no-console
    console.log(`[Database] MongoDB Connected: ${conn.connection.host}`);
    return;
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn(`[Database] MongoDB not connected (${error.message}) — running in Mock Mode.`);
    databaseState = "Mock Mode (DB Unavailable)";
    process.env.DB_MOCK_FALLBACK = "true";
  }
};

export default connectDB;
