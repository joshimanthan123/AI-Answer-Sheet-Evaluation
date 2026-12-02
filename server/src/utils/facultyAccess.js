import mongoose from "mongoose";
import User from "../models/User.js";
import Subject from "../models/Subject.js";
import Exam from "../models/Exam.js";
import Course from "../models/Course.js";
import Department from "../models/Department.js";
import AnswerSheet from "../models/AnswerSheet.js";
import { ROLES } from "../constants/roles.js";

/**
 * Returns common department aliases for fuzzy abbreviation matching.
 * e.g. "CE" matches "Computer Engineering", "CS", etc.
 */
export const getDepartmentAliases = (str) => {
  if (!str) return [];
  const clean = str.toString().toLowerCase().trim();
  const aliases = new Set([clean]);

  if (clean.includes("computer") || clean.includes("ce") || clean === "cs") {
    aliases.add("computer");
    aliases.add("engineering");
    aliases.add("ce");
    aliases.add("cs");
    aliases.add("cse");
  }
  if (clean.includes("information") || clean.includes("it")) {
    aliases.add("information");
    aliases.add("technology");
    aliases.add("it");
  }
  return Array.from(aliases);
};

/**
 * Retrieves all subject IDs and exam IDs accessible to a faculty member.
 * Includes directly assigned subjects/exams, department-level subjects/exams,
 * and answer sheets directly assigned via facultyId.
 *
 * @param {string|mongoose.Types.ObjectId} userId Faculty user ID.
 * @returns {Promise<{ subjectIds: mongoose.Types.ObjectId[], examIds: mongoose.Types.ObjectId[], isAdmin: boolean }>}
 */
export const getFacultyAccessibleExamAndSubjectIds = async (userId) => {
  if (!userId) {
    return { subjectIds: [], examIds: [], isAdmin: false };
  }

  const user = await User.findById(userId).lean();
  if (!user) {
    return { subjectIds: [], examIds: [], isAdmin: false };
  }

  // Admins have access to everything
  if (user.role === ROLES.ADMIN || user.role === "admin") {
    const allSubjects = await Subject.find({ isDeleted: false }).select("_id").lean();
    const allExams = await Exam.find({ isDeleted: { $ne: true } }).select("_id").lean();
    return {
      subjectIds: allSubjects.map((s) => s._id),
      examIds: allExams.map((e) => e._id),
      isAdmin: true,
    };
  }

  // 1. Directly assigned subjects
  const directSubjects = await Subject.find({ faculty: user._id, isDeleted: false }).select("_id").lean();
  const subjectIdSet = new Set(directSubjects.map((s) => s._id.toString()));
  const subjectIds = directSubjects.map((s) => s._id);

  // 2. Department-level subjects if faculty has a department
  if (user.department) {
    const userDeptStr = user.department.toString().toLowerCase().trim();
    const userAliases = getDepartmentAliases(userDeptStr);

    const allDepts = await Department.find({ isDeleted: false }).lean();
    const matchedDeptIds = allDepts
      .filter((d) => {
        const idStr = d._id.toString().toLowerCase();
        const codeStr = (d.code || "").toLowerCase();
        const nameStr = (d.name || "").toLowerCase();

        if (idStr === userDeptStr) return true;

        for (const alias of userAliases) {
          if (alias.length <= 2) {
            const regex = new RegExp(`\\b${alias}\\b`, "i");
            if (
              codeStr === alias ||
              codeStr.startsWith(alias + "-") ||
              codeStr.startsWith(alias + "_") ||
              regex.test(nameStr)
            ) {
              return true;
            }
          } else {
            if (codeStr.includes(alias) || nameStr.includes(alias)) {
              return true;
            }
          }
        }
        return false;
      })
      .map((d) => d._id);

    if (matchedDeptIds.length > 0) {
      const matchedCourses = await Course.find({
        department: { $in: matchedDeptIds },
        isDeleted: false,
      })
        .select("_id")
        .lean();
      const matchedCourseIds = matchedCourses.map((c) => c._id);

      const deptSubjects = await Subject.find({
        course: { $in: matchedCourseIds },
        isDeleted: false,
      })
        .select("_id")
        .lean();

      for (const ds of deptSubjects) {
        const dsIdStr = ds._id.toString();
        if (!subjectIdSet.has(dsIdStr)) {
          subjectIdSet.add(dsIdStr);
          subjectIds.push(ds._id);
        }
      }
    }
  }

  // 3. Exams created by faculty, or linked to accessible subjects
  const examQuery = {
    $or: [{ createdBy: user._id }, { subject: { $in: subjectIds } }],
    isDeleted: false,
  };
  const exams = await Exam.find(examQuery).select("_id").lean();
  const examIdSet = new Set(exams.map((e) => e._id.toString()));
  const examIds = exams.map((e) => e._id);

  // 4. Exams linked to AnswerSheets assigned to this faculty
  const assignedSheets = await AnswerSheet.find({ facultyId: user._id, isDeleted: false })
    .select("exam")
    .lean();
  for (const s of assignedSheets) {
    if (s.exam) {
      const examStr = s.exam.toString();
      if (!examIdSet.has(examStr)) {
        examIdSet.add(examStr);
        examIds.push(s.exam);
      }
    }
  }

  return { subjectIds, examIds, isAdmin: false };
};

/**
 * Checks whether a faculty user is authorized to view or manage an exam.
 */
export const isFacultyAuthorizedForExam = async (examIdOrDoc, userId) => {
  if (!examIdOrDoc || !userId) return false;

  const user = await User.findById(userId).lean();
  if (!user) return false;
  if (user.role === ROLES.ADMIN || user.role === "admin") return true;

  const exam =
    typeof examIdOrDoc === "object" && examIdOrDoc.createdBy
      ? examIdOrDoc
      : await Exam.findById(examIdOrDoc).lean();

  if (!exam) return false;

  // Direct creator
  if (exam.createdBy && exam.createdBy.toString() === userId.toString()) {
    return true;
  }

  // Direct subject faculty
  if (exam.subject) {
    const subject = await Subject.findById(exam.subject).lean();
    if (subject) {
      if (subject.faculty && subject.faculty.toString() === userId.toString()) {
        return true;
      }

      // Department matching
      if (user.department && subject.course) {
        const course = await Course.findById(subject.course).lean();
        if (course && course.department) {
          const dept = await Department.findById(course.department).lean();
          if (dept) {
            const userDeptStr = user.department.toString().toLowerCase().trim();
            const userAliases = getDepartmentAliases(userDeptStr);
            const deptCode = (dept.code || "").toLowerCase();
            const deptName = (dept.name || "").toLowerCase();

            for (const alias of userAliases) {
              if (alias.length <= 2) {
                const regex = new RegExp(`\\b${alias}\\b`, "i");
                if (
                  deptCode === alias ||
                  deptCode.startsWith(alias + "-") ||
                  deptCode.startsWith(alias + "_") ||
                  regex.test(deptName)
                ) {
                  return true;
                }
              } else {
                if (deptCode.includes(alias) || deptName.includes(alias)) {
                  return true;
                }
              }
            }
          }
        }
      }
    }
  }

  // Check if any answer sheets for this exam are assigned to this faculty
  const sheet = await AnswerSheet.findOne({ exam: exam._id, facultyId: userId, isDeleted: false }).lean();
  if (sheet) return true;

  return false;
};

/**
 * Checks whether a faculty user is authorized to view or review an answer sheet.
 */
export const isFacultyAuthorizedForAnswerSheet = async (sheetIdOrDoc, userId) => {
  if (!sheetIdOrDoc || !userId) return false;

  const user = await User.findById(userId).lean();
  if (!user) return false;
  if (user.role === ROLES.ADMIN || user.role === "admin") return true;

  const sheet =
    typeof sheetIdOrDoc === "object" && sheetIdOrDoc.exam
      ? sheetIdOrDoc
      : await AnswerSheet.findById(sheetIdOrDoc).lean();

  if (!sheet) return false;

  // Direct assignment
  if (sheet.facultyId && sheet.facultyId.toString() === userId.toString()) {
    return true;
  }

  // Answer sheet creator (if faculty uploaded it)
  if (sheet.createdBy && sheet.createdBy.toString() === userId.toString()) {
    return true;
  }

  // Exam authorization
  if (sheet.exam) {
    return isFacultyAuthorizedForExam(sheet.exam, userId);
  }

  return false;
};

export default {
  getDepartmentAliases,
  getFacultyAccessibleExamAndSubjectIds,
  isFacultyAuthorizedForExam,
  isFacultyAuthorizedForAnswerSheet,
};
