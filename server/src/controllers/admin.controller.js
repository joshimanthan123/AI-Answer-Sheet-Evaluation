import dashboardService from "../services/dashboard.service.js";
import User from "../models/User.js";
import SystemAuditLog from "../models/SystemAuditLog.js";
import { sendSuccess } from "../helpers/response.js";
import { STATUS_CODES } from "../constants/statusCodes.js";
import asyncHandler from "../utils/asyncHandler.js";

export const getAdminDashboard = asyncHandler(async (req, res) => {
  const result = await dashboardService.getAdminDashboard();
  return sendSuccess(res, STATUS_CODES.OK, "Admin dashboard retrieved successfully", result);
});

export const getUsers = asyncHandler(async (req, res) => {
  const users = await User.find({ isDeleted: { $ne: true } })
    .select("name email role rollNumber isActive createdAt updatedAt")
    .sort({ createdAt: -1 })
    .limit(200)
    .lean();
  const formatted = users.map((u) => ({
    id: String(u._id),
    _id: String(u._id),
    name: u.name,
    email: u.email,
    role: u.role,
    rollNumber: u.rollNumber,
    status: u.isActive === false ? "offline" : "active",
    createdAt: u.createdAt,
  }));
  return sendSuccess(res, STATUS_CODES.OK, "Users retrieved successfully", formatted);
});

export const updateUserRole = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { role } = req.body || {};
  const updated = await User.findByIdAndUpdate(
    id,
    { role },
    { new: true, select: "name email role rollNumber isActive" }
  ).lean();
  if (!updated) {
    return res.status(STATUS_CODES.NOT_FOUND).json({ success: false, message: "User not found" });
  }
  return sendSuccess(res, STATUS_CODES.OK, "User role updated", {
    id: String(updated._id),
    _id: String(updated._id),
    name: updated.name,
    email: updated.email,
    role: updated.role,
    status: updated.isActive === false ? "offline" : "active",
  });
});

export const getAuditLogs = asyncHandler(async (req, res) => {
  const logs = await SystemAuditLog.find()
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();
  const formatted = logs.map((l) => ({
    id: String(l._id),
    timestamp: l.createdAt || new Date().toISOString(),
    action: l.action || l.eventType || "SYSTEM_EVENT",
    user: l.actorEmail || l.actorName || String(l.actorId || "system"),
    details: l.details || l.description || "",
    status: l.status || "success",
  }));
  return sendSuccess(res, STATUS_CODES.OK, "Audit logs retrieved", formatted);
});

export default {
  getAdminDashboard,
  getUsers,
  updateUserRole,
  getAuditLogs,
};
