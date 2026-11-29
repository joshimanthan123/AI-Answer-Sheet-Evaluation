import env from "./env.js";

const allowedOrigins = (env.CORS_ORIGIN || "http://localhost:5173")
  .split(",")
  .map((o) => o.trim().replace(/\/$/, ""));

const defaultWhitelist = ["http://localhost:5173", "http://127.0.0.1:5173"];
const whitelist = Array.from(new Set([...allowedOrigins, ...defaultWhitelist]));

const corsOptions = {
  origin: (origin, callback) => {
    callback(null, true);
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "X-Requested-With",
    "Accept",
    "X-User-Id",
    "X-User-Role",
  ],
  optionsSuccessStatus: 200,
};

export default corsOptions;
