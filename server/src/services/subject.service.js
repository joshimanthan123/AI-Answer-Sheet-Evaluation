import mongoose from "mongoose";
import Subject from "../models/Subject.js";
import Course from "../models/Course.js";
import User from "../models/User.js";
import ApiError from "../utils/ApiError.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import { ROLES } from "../constants/roles.js";

export const createSubject = async (data, userId) => {
  // Validate course exists
  const course = await Course.findOne({ _id: data.course, isDeleted: { $ne: true } });
  if (!course) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Course reference not found or is inactive");
  }

  // Validate faculty exists and has faculty role
  const faculty = await User.findOne({
    _id: data.faculty,
    isDeleted: { $ne: true },
    role: ROLES.FACULTY,
  });
  if (!faculty) {
    throw new ApiError(
      STATUS_CODES.NOT_FOUND,
      "Faculty user reference not found, is inactive, or role is invalid"
    );
  }

  const existing = await Subject.findOne({
    $or: [{ name: data.name }, { code: data.code.toUpperCase() }],
    isDeleted: false,
  });
  if (existing) {
    throw new ApiError(STATUS_CODES.CONFLICT, "Subject name or code already exists");
  }

  const subject = await Subject.create({
    ...data,
    createdBy: userId,
    updatedBy: userId,
  });
  return subject;
};

export const getSubjectById = async (id) => {
  const subject = await Subject.findOne({ _id: id, isDeleted: false })
    .populate("course", "name code")
    .populate("faculty", "name email department")
    .populate("createdBy", "name email")
    .populate("updatedBy", "name email");
  if (!subject) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Subject not found");
  }
  return subject;
};

export const getAllSubjects = async (query = {}) => {
  const {
    page = 1,
    limit = 10,
    search = "",
    sort = "-createdAt",
    isActive,
    course,
    faculty,
    semester,
    ...filters
  } = query;

  const mongoQuery = { isDeleted: false };

  if (search && typeof search === "string") {
    const escapedSearch = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    mongoQuery.$or = [
      { name: { $regex: escapedSearch, $options: "i" } },
      { code: { $regex: escapedSearch, $options: "i" } },
    ];
  }

  if (isActive !== undefined && isActive !== "") {
    mongoQuery.isActive = isActive === "true" || isActive === true;
  }

  if (course && typeof course === "string") {
    mongoQuery.course = course;
  }

  if (faculty && typeof faculty === "string") {
    mongoQuery.faculty = faculty;
  }

  if (semester !== undefined && semester !== "") {
    const semNum = Number(semester);
    if (!Number.isNaN(semNum)) {
      mongoQuery.semester = semNum;
    }
  }

  if (filters.department && typeof filters.department === "string") {
    mongoQuery.department = filters.department;
  }

  const skip = (Number(page) - 1) * Number(limit);
  const limitNum = Number(limit);

  const total = await Subject.countDocuments(mongoQuery);
  const data = await Subject.find(mongoQuery)
    .sort(sort)
    .skip(skip)
    .limit(limitNum)
    .populate("course", "name code")
    .populate("faculty", "name email department")
    .populate("createdBy", "name email")
    .populate("updatedBy", "name email");

  return {
    data,
    pagination: {
      total,
      page: Number(page),
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum),
    },
  };
};

export const updateSubject = async (id, data, userId) => {
  const subject = await Subject.findOne({ _id: id, isDeleted: false });
  if (!subject) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Subject not found");
  }

  // Validate ownership
  const user = await User.findById(userId);
  if (user && user.role === ROLES.FACULTY && subject.faculty.toString() !== userId.toString()) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "Access denied. You do not own this subject.");
  }

  if (data.course) {
    const course = await Course.findOne({ _id: data.course, isDeleted: { $ne: true } });
    if (!course) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Course reference not found or is inactive");
    }
  }

  if (data.faculty) {
    const faculty = await User.findOne({
      _id: data.faculty,
      isDeleted: { $ne: true },
      role: ROLES.FACULTY,
    });
    if (!faculty) {
      throw new ApiError(STATUS_CODES.NOT_FOUND, "Faculty user reference not found or is invalid");
    }
  }

  // Check unique key conflicts
  const conflictsCheck = [];
  if (data.name && data.name !== subject.name) {
    conflictsCheck.push({ name: data.name });
  }
  if (data.code && data.code.toUpperCase() !== subject.code) {
    conflictsCheck.push({ code: data.code.toUpperCase() });
  }

  if (conflictsCheck.length > 0) {
    const existing = await Subject.findOne({
      $or: conflictsCheck,
      isDeleted: false,
      _id: { $ne: id },
    });
    if (existing) {
      throw new ApiError(STATUS_CODES.CONFLICT, "Subject name or code already exists");
    }
  }

  if (data.name) {
    subject.name = data.name; // Triggers slug pre-save regen
  }

  Object.assign(subject, data);
  subject.updatedBy = userId;

  await subject.save();
  return subject;
};

export const deleteSubject = async (id, userId) => {
  const subject = await Subject.findOne({ _id: id, isDeleted: false });
  if (!subject) {
    throw new ApiError(STATUS_CODES.NOT_FOUND, "Subject not found");
  }

  // Validate ownership
  const user = await User.findById(userId);
  if (user && user.role === ROLES.FACULTY && subject.faculty.toString() !== userId.toString()) {
    throw new ApiError(STATUS_CODES.FORBIDDEN, "Access denied. You do not own this subject.");
  }

  // Check dependent data (Exams, ReferenceAnswers, AnswerSheets)
  try {
    const Exam = mongoose.model("Exam");
    const examCount = await Exam.countDocuments({ subject: id, isDeleted: { $ne: true } });
    if (examCount > 0) {
      throw new ApiError(
        STATUS_CODES.CONFLICT,
        `Cannot delete subject because ${examCount} active exam(s) are linked to it.`
      );
    }

    if (mongoose.models.ReferenceAnswer) {
      const ReferenceAnswer = mongoose.model("ReferenceAnswer");
      const refCount = await ReferenceAnswer.countDocuments({ subjectId: id, isDeleted: { $ne: true } });
      if (refCount > 0) {
        throw new ApiError(
          STATUS_CODES.CONFLICT,
          `Cannot delete subject because ${refCount} reference answer(s) are linked to it.`
        );
      }
    }

    if (mongoose.models.AnswerSheet) {
      const AnswerSheet = mongoose.model("AnswerSheet");
      const sheetCount = await AnswerSheet.countDocuments({ subject: id, isDeleted: { $ne: true } });
      if (sheetCount > 0) {
        throw new ApiError(
          STATUS_CODES.CONFLICT,
          `Cannot delete subject because ${sheetCount} student submission(s) are linked to it.`
        );
      }
    }
  } catch (err) {
    if (err.name === "ApiError") throw err;
    console.warn("Unable to perform subject dependency check:", err);
  }

  subject.isDeleted = true;
  subject.isActive = false;
  subject.updatedBy = userId;

  await subject.save();
  return subject;
};

export default {
  createSubject,
  getSubjectById,
  getAllSubjects,
  updateSubject,
  deleteSubject,
};
