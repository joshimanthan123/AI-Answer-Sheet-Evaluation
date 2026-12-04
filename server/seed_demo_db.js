import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import User from "./src/models/User.js";
import Department from "./src/models/Department.js";
import Course from "./src/models/Course.js";
import Subject from "./src/models/Subject.js";
import Exam from "./src/models/Exam.js";
import AnswerKey from "./src/models/AnswerKey.js";
import ReferenceAnswer from "./src/models/ReferenceAnswer.js";
import AnswerSheet from "./src/models/AnswerSheet.js";
import Evaluation from "./src/models/Evaluation.js";
import SystemAuditLog from "./src/models/SystemAuditLog.js";

const DEMO_URI = process.env.DEMO_MONGODB_URI || "mongodb://127.0.0.1:27017/ai_evaluation_demo_db";

async function seed() {
  await mongoose.connect(DEMO_URI);
  console.log(`Connected to isolated demo DB: ${DEMO_URI}`);

  // Clear only the isolated demo database collections
  await Promise.all([
    User.deleteMany({}),
    Department.deleteMany({}),
    Course.deleteMany({}),
    Subject.deleteMany({}),
    Exam.deleteMany({}),
    AnswerKey.deleteMany({}),
    ReferenceAnswer.deleteMany({}),
    AnswerSheet.deleteMany({}),
    Evaluation.deleteMany({}),
    SystemAuditLog.deleteMany({}),
  ]);

  const plainPassword = "DemoPass@123";

  // 1. Users
  const admin = await User.create({
    name: "System Administrator",
    email: "admin.demo@gradeai.edu",
    password: plainPassword,
    role: "admin",
    isActive: true,
  });

  const faculty = await User.create({
    name: "Dr. Aarav Sharma",
    email: "faculty.demo@gradeai.edu",
    password: plainPassword,
    role: "faculty",
    isActive: true,
  });

  const studentsData = [
    { name: "Aarav Patel", email: "aarav.patel@gradeai.edu", rollNumber: "22CE001" },
    { name: "Diya Mehta", email: "diya.mehta@gradeai.edu", rollNumber: "22CE002" },
    { name: "Rohan Verma", email: "rohan.verma@gradeai.edu", rollNumber: "22CE003" },
    { name: "Priya Nair", email: "priya.nair@gradeai.edu", rollNumber: "22CE004" },
    { name: "Kabir Joshi", email: "kabir.joshi@gradeai.edu", rollNumber: "22CE005" },
  ];

  const students = [];
  for (const s of studentsData) {
    students.push(
      await User.create({
        ...s,
        password: plainPassword,
        role: "student",
        isActive: true,
      })
    );
  }

  // 2. Department, Course, Subject
  const dept = await Department.create({
    name: "Computer Engineering",
    code: "CE",
    createdBy: admin._id,
  });

  const course = await Course.create({
    name: "B.Tech Computer Engineering",
    code: "BTCE",
    department: dept._id,
    totalSemesters: 8,
    durationYears: 4,
    createdBy: admin._id,
  });

  const subject = await Subject.create({
    name: "Computer Networks",
    code: "CS301",
    department: dept._id,
    course: course._id,
    semester: 5,
    credits: 4,
    faculty: faculty._id,
    createdBy: faculty._id,
  });

  // 3. Exam with 4 structured questions & rubrics
  const examQuestions = [
    {
      questionNumber: 1,
      questionText:
        "Explain the OSI 7-layer reference model and describe the responsibilities of the Network and Transport layers.",
      maximumMarks: 10,
      modelAnswer:
        "The OSI model has 7 layers: Physical, Data Link, Network, Transport, Session, Presentation, and Application. The Network layer handles logical IP addressing, packet forwarding, and routing across networks. The Transport layer provides end-to-end process delivery, segmentation, flow control, and error recovery.",
      rubric: [
        { criterion: "List all 7 OSI layers accurately", maxMarks: 3 },
        { criterion: "Network layer IP addressing and routing", maxMarks: 3.5 },
        { criterion: "Transport layer end-to-end delivery and flow control", maxMarks: 3.5 },
      ],
      evaluationConfig: {
        version: 1,
        modelAnswer:
          "The OSI model has 7 layers: Physical, Data Link, Network, Transport, Session, Presentation, and Application. The Network layer handles logical IP addressing, packet forwarding, and routing across networks. The Transport layer provides end-to-end process delivery, segmentation, flow control, and error recovery.",
        keywords: ["Physical", "Data Link", "Network", "Transport", "IP addressing", "routing", "flow control", "segmentation"],
        rubric: [
          { criterion: "List all 7 OSI layers accurately", maxMarks: 3 },
          { criterion: "Network layer IP addressing and routing", maxMarks: 3.5 },
          { criterion: "Transport layer end-to-end delivery and flow control", maxMarks: 3.5 },
        ],
      },
    },
    {
      questionNumber: 2,
      questionText:
        "Compare TCP and UDP protocols in terms of reliability, connection setup, flow control, and real-world use cases.",
      maximumMarks: 10,
      modelAnswer:
        "TCP is connection-oriented, uses a 3-way handshake, guarantees reliable ordered delivery with sliding window flow control, and is used for HTTP and email. UDP is connectionless, has low overhead without handshake or retransmission, and is used for DNS, VoIP, and live streaming.",
      rubric: [
        { criterion: "TCP connection setup (3-way handshake) and reliability", maxMarks: 4 },
        { criterion: "UDP connectionless low-overhead behavior", maxMarks: 3 },
        { criterion: "Flow control and real-world use cases (HTTP, DNS, VoIP)", maxMarks: 3 },
      ],
      evaluationConfig: {
        version: 1,
        modelAnswer:
          "TCP is connection-oriented, uses a 3-way handshake, guarantees reliable ordered delivery with sliding window flow control, and is used for HTTP and email. UDP is connectionless, has low overhead without handshake or retransmission, and is used for DNS, VoIP, and live streaming.",
        keywords: ["3-way handshake", "reliable", "sliding window", "connectionless", "DNS", "VoIP", "HTTP"],
        rubric: [
          { criterion: "TCP connection setup (3-way handshake) and reliability", maxMarks: 4 },
          { criterion: "UDP connectionless low-overhead behavior", maxMarks: 3 },
          { criterion: "Flow control and real-world use cases (HTTP, DNS, VoIP)", maxMarks: 3 },
        ],
      },
    },
    {
      questionNumber: 3,
      questionText:
        "Differentiate between Distance Vector and Link State routing algorithms with examples (RIP and OSPF).",
      maximumMarks: 10,
      modelAnswer:
        "Distance Vector routing (RIP) shares routing tables with immediate neighbors using the Bellman-Ford algorithm and hop count metric. Link State routing (OSPF) floods link state advertisements to build a complete topology graph and runs Dijkstra's shortest path algorithm.",
      rubric: [
        { criterion: "Distance Vector (RIP) neighbor table sharing & Bellman-Ford", maxMarks: 4 },
        { criterion: "Link State (OSPF) LSA flooding & full topology", maxMarks: 4 },
        { criterion: "Dijkstra shortest path algorithm comparison", maxMarks: 2 },
      ],
      evaluationConfig: {
        version: 1,
        modelAnswer:
          "Distance Vector routing (RIP) shares routing tables with immediate neighbors using the Bellman-Ford algorithm and hop count metric. Link State routing (OSPF) floods link state advertisements to build a complete topology graph and runs Dijkstra's shortest path algorithm.",
        keywords: ["Distance Vector", "RIP", "Bellman-Ford", "Link State", "OSPF", "Dijkstra", "hop count"],
        rubric: [
          { criterion: "Distance Vector (RIP) neighbor table sharing & Bellman-Ford", maxMarks: 4 },
          { criterion: "Link State (OSPF) LSA flooding & full topology", maxMarks: 4 },
          { criterion: "Dijkstra shortest path algorithm comparison", maxMarks: 2 },
        ],
      },
    },
    {
      questionNumber: 4,
      questionText:
        "Describe how CSMA/CD works in wired Ethernet and explain why collision detection is not used in IEEE 802.11 Wi-Fi.",
      maximumMarks: 10,
      modelAnswer:
        "CSMA/CD senses the carrier before transmitting, detects collisions via voltage changes, sends a jam signal, and applies binary exponential backoff. IEEE 802.11 Wi-Fi avoids collision detection because wireless radios cannot transmit and listen simultaneously and face the hidden terminal problem; instead it uses CSMA/CA with RTS/CTS.",
      rubric: [
        { criterion: "CSMA/CD carrier sensing, jam signal, and binary exponential backoff", maxMarks: 5 },
        { criterion: "Why Wi-Fi cannot detect collisions (hidden terminal, half-duplex radio)", maxMarks: 3 },
        { criterion: "CSMA/CA and RTS/CTS mechanism", maxMarks: 2 },
      ],
      evaluationConfig: {
        version: 1,
        modelAnswer:
          "CSMA/CD senses the carrier before transmitting, detects collisions via voltage changes, sends a jam signal, and applies binary exponential backoff. IEEE 802.11 Wi-Fi avoids collision detection because wireless radios cannot transmit and listen simultaneously and face the hidden terminal problem; instead it uses CSMA/CA with RTS/CTS.",
        keywords: ["CSMA/CD", "jam signal", "exponential backoff", "hidden terminal", "CSMA/CA", "RTS/CTS"],
        rubric: [
          { criterion: "CSMA/CD carrier sensing, jam signal, and binary exponential backoff", maxMarks: 5 },
          { criterion: "Why Wi-Fi cannot detect collisions (hidden terminal, half-duplex radio)", maxMarks: 3 },
          { criterion: "CSMA/CA and RTS/CTS mechanism", maxMarks: 2 },
        ],
      },
    },
  ];

  const exam = await Exam.create({
    title: "CS301 - Computer Networks Mid-Semester Exam",
    subject: subject._id,
    subjectName: "Computer Networks",
    examType: "Midterm",
    examDate: new Date(),
    duration: 90,
    totalMarks: 40,
    passingMarks: 16,
    examStatus: "Active",
    isPublished: true,
    answerKeyStatus: "locked",
    questions: examQuestions,
    createdBy: faculty._id,
  });

  // 4. Approved Model Answer Key
  const answerKey = await AnswerKey.create({
    examId: exam._id,
    uploadedBy: faculty._id,
    fileName: "cn_model_answer_key.pdf",
    fileUrl: "/uploads/demo/cn_model_answer_key.pdf",
    uploadStatus: "Approved",
    isActive: true,
    version: 1,
    extractedText: examQuestions.map((q) => `Q${q.questionNumber}. ${q.modelAnswer}`).join("\n\n"),
    parsedAnswers: examQuestions.map((q) => ({
      questionNumber: q.questionNumber,
      answerText: q.modelAnswer,
      maxMarks: q.maximumMarks,
    })),
  });

  // 5. Previous-Year Reference Answer Sheets (3 approved sheets for multi-selection)
  const refYears = [
    { year: 2025, title: "2025 Topper Reference Sheet (39/40)", file: "cn_prev_ref_2025.pdf", score: 39 },
    { year: 2024, title: "2024 Model Reference Sheet (37/40)", file: "cn_prev_ref_2024.pdf", score: 37 },
    { year: 2023, title: "2023 Benchmark Reference Sheet (35/40)", file: "cn_prev_ref_2023.pdf", score: 35 },
  ];

  for (const r of refYears) {
    await ReferenceAnswer.create({
      title: r.title,
      examId: exam._id,
      subjectId: subject._id,
      uploadedBy: faculty._id,
      fileName: r.file,
      fileUrl: `/uploads/demo/${r.file}`,
      sourceFile: {
        filename: r.file,
        path: `/uploads/demo/${r.file}`,
        originalName: r.file,
        mimeType: "application/pdf",
      },
      academicYear: String(r.year),
      referenceStatus: "APPROVED",
      ocrStatus: "COMPLETED",
      isVerified: true,
      questions: examQuestions.map((q) => ({
        questionId: q._id,
        questionNumber: q.questionNumber,
        questionText: q.questionText,
        referenceAnswerText: q.modelAnswer,
        marksAwarded: Math.round((r.score / 40) * q.maximumMarks * 10) / 10,
        maxMarks: q.maximumMarks,
        confidence: 0.96,
      })),
    });
  }

  // 6. Student Answer Sheets (5 realistic states)
  const [aarav, diya, rohan, priya, kabir] = students;

  // 6a. Aarav Patel (22CE001) - Completed AI Evaluation, Pending Faculty Review
  const aaravSheet = await AnswerSheet.create({
    student: aarav._id,
    exam: exam._id,
    subject: subject._id,
    facultyId: faculty._id,
    uploadedFileName: "cn_student_aarav_22CE001.pdf",
    uploadedFileUrl: "/uploads/demo/cn_student_aarav_22CE001.pdf",
    documentReference: "/uploads/demo/cn_student_aarav_22CE001.pdf",
    submissionType: "pdf_upload",
    isFinalSubmission: true,
    submittedAt: new Date(Date.now() - 3600 * 1000 * 3),
    submissionStatus: "Evaluation Completed",
    processingStatus: "completed",
    ocrStatus: "completed",
    segmentationStatus: "completed",
    evaluationStatus: "EVALUATION_COMPLETED",
    reviewStatus: "READY_FOR_FACULTY_REVIEW",
    ocrConfidence: 0.94,
    extractedText:
      "Q1. The OSI model consists of 7 layers: Physical, Data Link, Network, Transport, Session, Presentation, and Application. The Network layer manages logical IP addressing, packet forwarding, and routing. The Transport layer ensures end-to-end delivery, segmentation, flow control, and error recovery.\nQ2. TCP is connection-oriented using a 3-way handshake, reliable ordered delivery, and sliding window flow control for HTTP. UDP is connectionless with low overhead, ideal for VoIP and DNS.\nQ3. Distance Vector routing such as RIP exchanges neighbor tables using Bellman-Ford and hop count. Link State routing such as OSPF floods link state packets and computes shortest paths with Dijkstra.\nQ4. CSMA/CD detects collisions on Ethernet, transmits a jam signal, and waits with binary exponential backoff. Wi-Fi 802.11 uses CSMA/CA because of hidden terminals.",
    answers: [
      {
        questionId: exam.questions[0]._id,
        questionNumber: 1,
        recognizedText:
          "The OSI model consists of 7 layers: Physical, Data Link, Network, Transport, Session, Presentation, and Application. The Network layer manages logical IP addressing, packet forwarding, and routing. The Transport layer ensures end-to-end delivery, segmentation, flow control, and error recovery.",
        originalOcrText:
          "The OSI model consists of 7 layers: Physical, Data Link, Network, Transport, Session, Presentation, and Application. The Network layer manages logical IP addressing, packet forwarding, and routing. The Transport layer ensures end-to-end delivery, segmentation, flow control, and error recovery.",
        hwrStatus: "Completed",
        confidence: 0.95,
        confidenceLevel: "HIGH",
      },
      {
        questionId: exam.questions[1]._id,
        questionNumber: 2,
        recognizedText:
          "TCP is connection-oriented using a 3-way handshake, reliable ordered delivery, and sliding window flow control for HTTP. UDP is connectionless with low overhead, ideal for VoIP, DNS, and live streaming.",
        originalOcrText:
          "TCP is connection-oriented using a 3-way handshake, reliable ordered delivery, and sliding window flow control for HTTP. UDP is connectionless with low overhead, ideal for VoIP, DNS, and live streaming.",
        hwrStatus: "Completed",
        confidence: 0.94,
        confidenceLevel: "HIGH",
      },
      {
        questionId: exam.questions[2]._id,
        questionNumber: 3,
        recognizedText:
          "Distance Vector routing such as RIP exchanges neighbor tables using Bellman-Ford and hop count. Link State routing such as OSPF floods link state packets and computes shortest paths with Dijkstra.",
        originalOcrText:
          "Distance Vector routing such as RIP exchanges neighbor tables using Bellman-Ford and hop count. Link State routing such as OSPF floods link state packets and computes shortest paths with Dijkstra.",
        hwrStatus: "Completed",
        confidence: 0.93,
        confidenceLevel: "HIGH",
      },
      {
        questionId: exam.questions[3]._id,
        questionNumber: 4,
        recognizedText:
          "CSMA/CD senses the carrier, detects collisions on Ethernet, transmits a jam signal, and waits with binary exponential backoff. Wi-Fi 802.11 uses CSMA/CA instead of collision detection because wireless transceivers cannot listen while transmitting and due to hidden terminals.",
        originalOcrText:
          "CSMA/CD senses the carrier, detects collisions on Ethernet, transmits a jam signal, and waits with binary exponential backoff. Wi-Fi 802.11 uses CSMA/CA instead of collision detection because wireless transceivers cannot listen while transmitting and due to hidden terminals.",
        hwrStatus: "Completed",
        confidence: 0.94,
        confidenceLevel: "HIGH",
      },
    ],
    evaluationSummary: {
      totalQuestions: 4,
      evaluatedQuestions: 4,
      totalAwardedMarks: 36,
      totalMaximumMarks: 40,
      percentage: 90,
      averageConfidence: 0.93,
    },
  });

  const aaravEval = await Evaluation.create({
    answerSheet: aaravSheet._id,
    evaluationType: "AI",
    obtainedMarks: 36,
    totalMarks: 40,
    percentage: 90,
    grade: "A+",
    evaluationStatus: "EVALUATION_COMPLETED",
    confidenceScore: 0.93,
    createdBy: faculty._id,
    updatedBy: faculty._id,
    questions: [
      {
        questionId: exam.questions[0]._id,
        questionNumber: 1,
        recognizedText: aaravSheet.answers[0].recognizedText,
        studentAnswer: aaravSheet.answers[0].recognizedText,
        modelAnswer: exam.questions[0].modelAnswer,
        aiMarks: 9.5,
        aiAwardedMarks: 9.5,
        finalAwardedMarks: 9.5,
        maximumMarks: 10,
        status: "completed",
        evaluationStatus: "completed",
        confidence: 0.95,
        matchedConcepts: ["Physical", "Data Link", "Network", "Transport", "IP addressing", "routing", "flow control"],
        missingConcepts: [],
        feedback: "Comprehensive explanation of all 7 OSI layers, Network IP routing, and Transport flow control.",
        criteriaScores: [
          { criterion: "List all 7 OSI layers accurately", marksAwarded: 3, maxMarks: 3, status: "matched", reason: "All 7 layers listed in order." },
          { criterion: "Network layer IP addressing and routing", marksAwarded: 3.5, maxMarks: 3.5, status: "matched", reason: "Accurately explained IP addressing and routing." },
          { criterion: "Transport layer end-to-end delivery and flow control", marksAwarded: 3, maxMarks: 3.5, status: "partial", reason: "Covered flow control and segmentation; minor detail on ports omitted." },
        ],
      },
      {
        questionId: exam.questions[1]._id,
        questionNumber: 2,
        recognizedText: aaravSheet.answers[1].recognizedText,
        studentAnswer: aaravSheet.answers[1].recognizedText,
        modelAnswer: exam.questions[1].modelAnswer,
        aiMarks: 9,
        aiAwardedMarks: 9,
        finalAwardedMarks: 9,
        maximumMarks: 10,
        status: "completed",
        evaluationStatus: "completed",
        confidence: 0.94,
        matchedConcepts: ["3-way handshake", "sliding window", "connectionless", "DNS", "VoIP", "HTTP"],
        missingConcepts: [],
        feedback: "Clear comparison of TCP reliability and UDP low-overhead use cases.",
        criteriaScores: [
          { criterion: "TCP connection setup (3-way handshake) and reliability", marksAwarded: 4, maxMarks: 4, status: "matched", reason: "Handshake and reliability clearly stated." },
          { criterion: "UDP connectionless low-overhead behavior", marksAwarded: 2.5, maxMarks: 3, status: "partial", reason: "Mentioned low overhead; could note no retransmission." },
          { criterion: "Flow control and real-world use cases (HTTP, DNS, VoIP)", marksAwarded: 2.5, maxMarks: 3, status: "partial", reason: "Good examples provided." },
        ],
      },
      {
        questionId: exam.questions[2]._id,
        questionNumber: 3,
        recognizedText: aaravSheet.answers[2].recognizedText,
        studentAnswer: aaravSheet.answers[2].recognizedText,
        modelAnswer: exam.questions[2].modelAnswer,
        aiMarks: 9,
        aiAwardedMarks: 9,
        finalAwardedMarks: 9,
        maximumMarks: 10,
        status: "completed",
        evaluationStatus: "completed",
        confidence: 0.92,
        matchedConcepts: ["Distance Vector", "RIP", "Bellman-Ford", "Link State", "OSPF", "Dijkstra"],
        missingConcepts: [],
        feedback: "Accurate distinction between RIP (Bellman-Ford) and OSPF (Dijkstra).",
        criteriaScores: [
          { criterion: "Distance Vector (RIP) neighbor table sharing & Bellman-Ford", marksAwarded: 3.5, maxMarks: 4, status: "matched", reason: "Correctly cited Bellman-Ford and hop count." },
          { criterion: "Link State (OSPF) LSA flooding & full topology", marksAwarded: 3.5, maxMarks: 4, status: "matched", reason: "Explained link state packet flooding." },
          { criterion: "Dijkstra shortest path algorithm comparison", marksAwarded: 2, maxMarks: 2, status: "matched", reason: "Correctly identified Dijkstra." },
        ],
      },
      {
        questionId: exam.questions[3]._id,
        questionNumber: 4,
        recognizedText: aaravSheet.answers[3].recognizedText,
        studentAnswer: aaravSheet.answers[3].recognizedText,
        modelAnswer: exam.questions[3].modelAnswer,
        aiMarks: 8.5,
        aiAwardedMarks: 8.5,
        finalAwardedMarks: 8.5,
        maximumMarks: 10,
        status: "completed",
        evaluationStatus: "completed",
        confidence: 0.91,
        matchedConcepts: ["CSMA/CD", "jam signal", "exponential backoff", "hidden terminal", "CSMA/CA"],
        missingConcepts: ["RTS/CTS"],
        feedback: "Strong answer on CSMA/CD and hidden terminal issue; explicitly mentioning RTS/CTS would complete it.",
        criteriaScores: [
          { criterion: "CSMA/CD carrier sensing, jam signal, and binary exponential backoff", marksAwarded: 5, maxMarks: 5, status: "matched", reason: "All steps covered." },
          { criterion: "Why Wi-Fi cannot detect collisions (hidden terminal, half-duplex radio)", marksAwarded: 2.5, maxMarks: 3, status: "matched", reason: "Half-duplex and hidden terminal explained." },
          { criterion: "CSMA/CA and RTS/CTS mechanism", marksAwarded: 1, maxMarks: 2, status: "partial", reason: "Mentioned CSMA/CA, missed RTS/CTS." },
        ],
      },
    ],
  });
  aaravSheet.evaluationId = aaravEval._id;
  await aaravSheet.save();

  // 6b. Diya Mehta (22CE002) - Pending OCR (Live PaddleOCR + AI Evaluation demo target!)
  await AnswerSheet.create({
    student: diya._id,
    exam: exam._id,
    subject: subject._id,
    facultyId: faculty._id,
    uploadedFileName: "cn_student_diya_22CE002.pdf",
    uploadedFileUrl: "/uploads/demo/cn_student_diya_22CE002.pdf",
    documentReference: "/uploads/demo/cn_student_diya_22CE002.pdf",
    submissionType: "pdf_upload",
    isFinalSubmission: true,
    submittedAt: new Date(Date.now() - 3600 * 1000 * 2),
    submissionStatus: "Pending",
    processingStatus: "uploaded",
    ocrStatus: "pending",
    segmentationStatus: "pending",
    evaluationStatus: "READY_FOR_EVALUATION",
    reviewStatus: "NOT_READY",
  });

  // 6c. Rohan Verma (22CE003) - OCR Completed, Ready for AI Eval (Partial Marks + Unanswered Q4!)
  await AnswerSheet.create({
    student: rohan._id,
    exam: exam._id,
    subject: subject._id,
    facultyId: faculty._id,
    uploadedFileName: "cn_student_rohan_22CE003.pdf",
    uploadedFileUrl: "/uploads/demo/cn_student_rohan_22CE003.pdf",
    documentReference: "/uploads/demo/cn_student_rohan_22CE003.pdf",
    submissionType: "pdf_upload",
    isFinalSubmission: true,
    submittedAt: new Date(Date.now() - 3600 * 1000 * 1.5),
    submissionStatus: "OCR Completed",
    processingStatus: "completed",
    ocrStatus: "completed",
    segmentationStatus: "completed",
    evaluationStatus: "READY_FOR_EVALUATION",
    reviewStatus: "NOT_READY",
    ocrConfidence: 0.91,
    extractedText:
      "Q1. OSI model has 7 layers. The Network layer is responsible for IP addressing and routing packets.\nQ2. TCP is reliable and uses a 3-way handshake. UDP is faster and connectionless.\nQ3. RIP uses Distance Vector routing with hop count. OSPF is another routing protocol.",
    answers: [
      {
        questionId: exam.questions[0]._id,
        questionNumber: 1,
        recognizedText: "OSI model has 7 layers. The Network layer is responsible for IP addressing and routing packets.",
        originalOcrText: "OSI model has 7 layers. The Network layer is responsible for IP addressing and routing packets.",
        hwrStatus: "Completed",
        confidence: 0.92,
        confidenceLevel: "HIGH",
      },
      {
        questionId: exam.questions[1]._id,
        questionNumber: 2,
        recognizedText: "TCP is reliable and uses a 3-way handshake. UDP is faster and connectionless.",
        originalOcrText: "TCP is reliable and uses a 3-way handshake. UDP is faster and connectionless.",
        hwrStatus: "Completed",
        confidence: 0.91,
        confidenceLevel: "HIGH",
      },
      {
        questionId: exam.questions[2]._id,
        questionNumber: 3,
        recognizedText: "RIP uses Distance Vector routing with hop count. OSPF is another routing protocol.",
        originalOcrText: "RIP uses Distance Vector routing with hop count. OSPF is another routing protocol.",
        hwrStatus: "Completed",
        confidence: 0.9,
        confidenceLevel: "HIGH",
      },
      {
        questionId: exam.questions[3]._id,
        questionNumber: 4,
        recognizedText: "",
        originalOcrText: "",
        hwrStatus: "Completed",
        confidence: 1.0,
        confidenceLevel: "HIGH",
      },
    ],
  });

  // 6d. Priya Nair (22CE004) - Finalized & Published Result
  const priyaSheet = await AnswerSheet.create({
    student: priya._id,
    exam: exam._id,
    subject: subject._id,
    facultyId: faculty._id,
    uploadedFileName: "cn_student_priya_22CE004.pdf",
    uploadedFileUrl: "/uploads/demo/cn_student_priya_22CE004.pdf",
    documentReference: "/uploads/demo/cn_student_priya_22CE004.pdf",
    submissionType: "pdf_upload",
    isFinalSubmission: true,
    submittedAt: new Date(Date.now() - 3600 * 1000 * 5),
    submissionStatus: "Published",
    processingStatus: "completed",
    ocrStatus: "completed",
    segmentationStatus: "completed",
    evaluationStatus: "FINALIZED",
    reviewStatus: "FINALIZED",
    finalizedAt: new Date(Date.now() - 3600 * 1000),
    finalizedBy: faculty._id,
    resultPublication: {
      status: "RESULT_PUBLISHED",
      publishedAt: new Date(Date.now() - 1800 * 1000),
      publishedBy: faculty._id,
    },
    ocrConfidence: 0.95,
    extractedText: "Q1-Q4 complete answers.",
    answers: exam.questions.map((q) => ({
      questionId: q._id,
      questionNumber: q.questionNumber,
      recognizedText: q.modelAnswer,
      originalOcrText: q.modelAnswer,
      hwrStatus: "Completed",
      confidence: 0.95,
      confidenceLevel: "HIGH",
    })),
    evaluationSummary: {
      totalQuestions: 4,
      evaluatedQuestions: 4,
      totalAwardedMarks: 34,
      totalMaximumMarks: 40,
      percentage: 85,
      averageConfidence: 0.94,
    },
  });

  const priyaEval = await Evaluation.create({
    answerSheet: priyaSheet._id,
    evaluationType: "AI",
    obtainedMarks: 34,
    totalMarks: 40,
    percentage: 85,
    grade: "A",
    evaluationStatus: "FINALIZED",
    confidenceScore: 0.94,
    evaluatedBy: faculty._id,
    createdBy: faculty._id,
    updatedBy: faculty._id,
    questions: exam.questions.map((q, idx) => ({
      questionId: q._id,
      questionNumber: q.questionNumber,
      recognizedText: q.modelAnswer,
      studentAnswer: q.modelAnswer,
      modelAnswer: q.modelAnswer,
      aiMarks: 8.5,
      aiAwardedMarks: 8.5,
      finalAwardedMarks: 8.5,
      maximumMarks: 10,
      status: "completed",
      evaluationStatus: "completed",
      confidence: 0.94,
      matchedConcepts: (examQuestions[idx]?.evaluationConfig?.keywords || []).slice(0, 4),
      missingConcepts: [],
      feedback: "Well-structured answer covering core networking principles.",
      facultyEvaluation: { status: "approved", finalMarks: 8.5, reviewedAt: new Date(), reviewedBy: faculty._id },
    })),
  });
  priyaSheet.evaluationId = priyaEval._id;
  await priyaSheet.save();

  // 6e. Kabir Joshi (22CE005) - Failed OCR sample
  await AnswerSheet.create({
    student: kabir._id,
    exam: exam._id,
    subject: subject._id,
    facultyId: faculty._id,
    uploadedFileName: "cn_student_kabir_22CE005.pdf",
    uploadedFileUrl: "/uploads/demo/cn_student_kabir_22CE005.pdf",
    documentReference: "/uploads/demo/cn_student_kabir_22CE005.pdf",
    submissionType: "pdf_upload",
    isFinalSubmission: true,
    submittedAt: new Date(Date.now() - 3600 * 1000 * 4),
    submissionStatus: "Failed",
    processingStatus: "failed",
    ocrStatus: "failed",
    segmentationStatus: "failed",
    evaluationStatus: "EVALUATION_FAILED",
    reviewStatus: "NOT_READY",
    errorMessage: "Low image contrast detected on scanned page 1; manual re-upload or retry recommended.",
  });

  // 7. System Audit Logs for Admin Portal
  await SystemAuditLog.insertMany([
    {
      action: "EXAM_CREATED",
      entityType: "Exam",
      entityId: exam._id,
      exam: exam._id,
      user: faculty._id,
      userName: faculty.name,
      userRole: "faculty",
      details: "Created CS301 - Computer Networks Mid-Semester Exam (40 marks)",
      status: "SUCCESS",
    },
    {
      action: "ANSWER_KEY_APPROVED",
      entityType: "AnswerKey",
      entityId: answerKey._id,
      exam: exam._id,
      user: faculty._id,
      userName: faculty.name,
      userRole: "faculty",
      details: "Approved Model Answer Key cn_model_answer_key.pdf",
      status: "SUCCESS",
    },
    {
      action: "RESULT_PUBLISHED",
      entityType: "AnswerSheet",
      entityId: priyaSheet._id,
      exam: exam._id,
      user: faculty._id,
      userName: faculty.name,
      userRole: "faculty",
      details: "Published finalized evaluation for Priya Nair (22CE004)",
      status: "SUCCESS",
    },
  ]);

  console.log("Demo database seeded successfully!");
  console.log("  Exam ID:", exam._id);
  console.log("  AnswerKey ID:", answerKey._id);
  console.log("  Accounts (password: DemoPass@123):");
  console.log("    Faculty:", faculty.email);
  console.log("    Admin:  ", admin.email);
  console.log("    Students:", students.map((s) => s.email).join(", "));
  await mongoose.disconnect();
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
