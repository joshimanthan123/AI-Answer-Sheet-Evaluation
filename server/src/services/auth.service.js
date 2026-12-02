import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import User from "../models/User.js";
import env from "../config/env.js";
import { databaseState } from "../config/db.js";
import ApiError from "../utils/ApiError.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import { MESSAGES } from "../constants/messages.js";
import { generateAccessToken, generateRefreshToken } from "../utils/generateToken.js";

// Keep a local in-memory storage of users during local dev Mock Mode
// to support local verification even if MongoDB is not running locally.
const mockUsersDb = [
  {
    _id: "665f1a2b3c4d5e6f7a8b9c01",
    id: "665f1a2b3c4d5e6f7a8b9c01",
    name: "Alex Johnson",
    email: "student@university.edu",
    password: "password",
    role: "student",
    rollNo: "24-CSE-0042",
    studentId: "24-CSE-0042",
    department: "CSE",
    semester: 5,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9c02",
    id: "665f1a2b3c4d5e6f7a8b9c02",
    name: "Dr. Sarah Jenkins",
    email: "faculty@university.edu",
    password: "password",
    role: "faculty",
    employeeId: "FAC-001",
    lecturerId: "FAC-001",
    department: "CSE",
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9c03",
    id: "665f1a2b3c4d5e6f7a8b9c03",
    name: "System Administrator",
    email: "admin@university.edu",
    password: "password",
    role: "admin",
    employeeId: "ADM-001",
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9c04",
    id: "665f1a2b3c4d5e6f7a8b9c04",
    name: "Test Student",
    email: "student@test.com",
    password: "Password123!",
    role: "student",
    rollNo: "STU001",
    studentId: "STU001",
    department: "CSE",
    semester: 5,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9c05",
    id: "665f1a2b3c4d5e6f7a8b9c05",
    name: "Test Faculty",
    email: "faculty@test.com",
    password: "Password123!",
    role: "faculty",
    employeeId: "FAC001",
    lecturerId: "FAC001",
    department: "CSE",
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9c06",
    id: "665f1a2b3c4d5e6f7a8b9c06",
    name: "Test Admin",
    email: "admin@test.com",
    password: "Password123!",
    role: "admin",
    employeeId: "ADM001",
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9c07",
    id: "665f1a2b3c4d5e6f7a8b9c07",
    name: "Student CE",
    email: "studentCE@gmail.com",
    password: "Password123!",
    role: "student",
    rollNo: "STUDCE001",
    studentId: "STUDCE001",
    department: "CE",
    semester: 5,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9c08",
    id: "665f1a2b3c4d5e6f7a8b9c08",
    name: "CE Faculty",
    email: "cefaculty@gmail.com",
    password: "Password123!",
    role: "faculty",
    employeeId: "LECCE001",
    lecturerId: "LECCE001",
    department: "CE",
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9c09",
    id: "665f1a2b3c4d5e6f7a8b9c09",
    name: "Demo Student",
    email: "student@demo.com",
    password: "password123",
    role: "student",
    rollNo: "24-CSE-0099",
    studentId: "24-CSE-0099",
    department: "CSE",
    semester: 5,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9c10",
    id: "665f1a2b3c4d5e6f7a8b9c10",
    name: "Demo Faculty",
    email: "faculty@demo.com",
    password: "password123",
    role: "faculty",
    employeeId: "FAC-099",
    lecturerId: "FAC-099",
    department: "CSE",
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
  {
    _id: "665f1a2b3c4d5e6f7a8b9c11",
    id: "665f1a2b3c4d5e6f7a8b9c11",
    name: "Demo Admin",
    email: "admin@demo.com",
    password: "password123",
    role: "admin",
    employeeId: "ADM-099",
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  },
];

export const registerUser = async (userData) => {
  const { email, role, lecturerId, studentId } = userData;

  // Check if we are running in mock DB mode
  const isMock = isDatabaseMockMode();

  if (isMock) {
    const existing = mockUsersDb.find((u) => u.email.toLowerCase() === email.toLowerCase());
    if (existing) {
      throw new ApiError(STATUS_CODES.CONFLICT, MESSAGES.AUTH.EMAIL_ALREADY_EXISTS);
    }
    if (role === "faculty" && lecturerId) {
      const existingLec = mockUsersDb.find(
        (u) => u.lecturerId === lecturerId || u.employeeId === lecturerId
      );
      if (existingLec) {
        throw new ApiError(STATUS_CODES.CONFLICT, "Lecturer ID is already registered.");
      }
    }
    if (role === "student" && studentId) {
      const existingStu = mockUsersDb.find(
        (u) => u.studentId === studentId || u.rollNo === studentId
      );
      if (existingStu) {
        throw new ApiError(STATUS_CODES.CONFLICT, "Student ID is already registered.");
      }
    }

    // Simulate mongoose pre-save and build the virtual object
    const newUser = {
      _id: `mock-id-${Date.now()}`,
      id: `mock-id-${Date.now()}`,
      name: userData.name,
      email: userData.email,
      role: userData.role || "student",
      department: userData.department || "",
      lecturerId: userData.lecturerId || "",
      studentId: userData.studentId || "",
      rollNo: userData.studentId || "",
      employeeId: userData.lecturerId || "",
      semester: userData.semester || null,
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockUsersDb.push({ ...newUser, password: userData.password }); // store password plaintext for comparisons
    return newUser;
  }

  // Real Database queries
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    throw new ApiError(STATUS_CODES.CONFLICT, MESSAGES.AUTH.EMAIL_ALREADY_EXISTS);
  }

  if (role === "faculty" && lecturerId) {
    const existingLecturer = await User.findOne({ lecturerId });
    if (existingLecturer) {
      throw new ApiError(STATUS_CODES.CONFLICT, "Lecturer ID is already registered.");
    }
    userData.employeeId = lecturerId;
  }

  if (role === "student" && studentId) {
    const existingStudent = await User.findOne({ studentId });
    if (existingStudent) {
      throw new ApiError(
        STATUS_CODES.CONFLICT,
        "Student ID/Enrollment Number is already registered."
      );
    }
    userData.rollNo = studentId;
  }

  const user = await User.create(userData);
  return user;
};

export const loginUser = async (email, password) => {
  const isMock = isDatabaseMockMode();
  const normalizedEmail = (email || "").trim().toLowerCase();

  let user;

  if (isMock) {
    const found = mockUsersDb.find((u) => u.email.toLowerCase() === normalizedEmail);
    if (!found || found.password !== password) {
      throw new ApiError(STATUS_CODES.UNAUTHORIZED, MESSAGES.AUTH.INVALID_CREDENTIALS);
    }
    const rest = { ...found };
    delete rest.password;
    user = rest;
  } else {
    user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      throw new ApiError(STATUS_CODES.UNAUTHORIZED, MESSAGES.AUTH.INVALID_CREDENTIALS);
    }
    const isPasswordValid = await user.comparePassword(password);
    if (!isPasswordValid) {
      throw new ApiError(STATUS_CODES.UNAUTHORIZED, MESSAGES.AUTH.INVALID_CREDENTIALS);
    }
  }

  if (!user.isActive) {
    throw new ApiError(STATUS_CODES.UNAUTHORIZED, "User account is suspended.");
  }

  // Generate tokens
  const payload = {
    id: user._id || user.id,
    email: user.email,
    role: user.role,
    name: user.name,
  };

  const accessToken = generateAccessToken(payload);
  const refreshToken = generateRefreshToken(payload);

  return { user, accessToken, refreshToken };
};

export const refreshAccessTokens = async (token) => {
  if (!token) {
    throw new ApiError(STATUS_CODES.UNAUTHORIZED, "Refresh Token is required");
  }

  try {
    const decoded = jwt.verify(token, env.JWT.REFRESH_SECRET);
    const isMock = isDatabaseMockMode();

    let user;
    if (isMock) {
      user = mockUsersDb.find((u) => (u._id || u.id) === decoded.id);
    } else {
      user = await User.findById(decoded.id);
    }

    if (!user || !user.isActive) {
      throw new ApiError(STATUS_CODES.UNAUTHORIZED, "Invalid refresh token or inactive user");
    }

    const payload = {
      id: user._id || user.id,
      email: user.email,
      role: user.role,
      name: user.name,
    };

    const accessToken = generateAccessToken(payload);
    const refreshToken = generateRefreshToken(payload); // generate a new one for rotation

    return { accessToken, refreshToken };
  } catch {
    throw new ApiError(STATUS_CODES.UNAUTHORIZED, "Invalid or expired Refresh Token");
  }
};

// Helper checking if db is disconnected and in mock mode
function isDatabaseMockMode() {
  return (
    process.env.DB_MOCK_FALLBACK === "true" ||
    databaseState.includes("Mock") ||
    mongoose.connection.readyState !== 1
  );
}

export default {
  registerUser,
  loginUser,
  refreshAccessTokens,
};
