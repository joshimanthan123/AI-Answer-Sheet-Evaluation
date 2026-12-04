import multer from "multer";
import path from "path";
import fs from "fs";
import env from "./env.js";
import ApiError from "../utils/ApiError.js";
import { STATUS_CODES } from "../constants/statusCodes.js";

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/jpg",
]);

// Make sure target uploads directories are initialized
const uploadDir = path.join(process.cwd(), "uploads");
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    cb(null, `${file.fieldname}-${uniqueSuffix}${path.extname(file.originalname)}`);
  },
});

const fileFilter = (req, file, cb) => {
  const fileExt = path.extname(file.originalname).substring(1).toLowerCase();
  const mime = String(file.mimetype || "").toLowerCase();

  if (!env.ALLOWED_FILE_EXTENSIONS.includes(fileExt)) {
    return cb(
      new ApiError(
        STATUS_CODES.BAD_REQUEST,
        `Invalid file extension '.${fileExt}'. Allowed formats: ${env.ALLOWED_FILE_EXTENSIONS.join(", ")}`
      ),
      false
    );
  }

  if (mime && !ALLOWED_MIME_TYPES.has(mime)) {
    return cb(
      new ApiError(
        STATUS_CODES.BAD_REQUEST,
        `Unsupported MIME type '${mime}'. Allowed formats: ${env.ALLOWED_FILE_EXTENSIONS.join(", ")}`
      ),
      false
    );
  }

  cb(null, true);
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: env.MAX_FILE_SIZE,
  },
});

export default upload;
