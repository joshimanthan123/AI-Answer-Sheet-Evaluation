export class MockLlmProvider {
  async evaluate(prompt, maxMarks = 10) {
    // Artificial latency (300 ms for fast test runs)
    await new Promise((resolve) => setTimeout(resolve, 300));

    // Parse rubric criteria from prompt if available
    const criteriaRegex = /Criterion:\s*"([^"]+)",\s*Max Marks:\s*([\d.]+)/g;
    const parsedCriteria = [];

    let match;
    while ((match = criteriaRegex.exec(prompt)) !== null) {
      parsedCriteria.push({
        criterion: match[1],
        maxMarks: parseFloat(match[2]),
      });
    }

    // Check if student answer indicates empty response
    const isEmpty = prompt.includes('Student OCR Digitized Answer:\n""') || prompt.includes('Student OCR Digitized Answer:\n"    "');

    if (isEmpty) {
      const emptyCriteria = parsedCriteria.map((c) => ({
        criterion: c.criterion,
        marksAwarded: 0,
        maxMarks: c.maxMarks,
        status: "missing",
        reason: "No answer provided.",
      }));
      return {
        marksAwarded: 0,
        maxMarks,
        percentage: 0,
        criteria: emptyCriteria,
        matchedConcepts: [],
        missingConcepts: ["all concepts"],
        feedback: "Unanswered question. No student response was detected.",
        confidence: 1.0,
        tokensUsed: { promptTokens: 100, completionTokens: 40, totalTokens: 140 },
      };
    }

    // Extract student answer & model answer from prompt for real lexical/rubric scoring
    const studentMatch = prompt.match(/Student OCR Digitized Answer:\s*\n"([\s\S]*?)"(?:\n|$)/);
    const studentAnswer = studentMatch ? studentMatch[1].trim() : "";
    const modelMatch = prompt.match(/(?:Official Model Answer|Model Answer):\s*\n"([\s\S]*?)"(?:\n|$)/);
    const modelAnswer = modelMatch ? modelMatch[1].trim() : "";
    const keywordsMatch = prompt.match(/Expected Keywords:\s*([^\n]+)/);
    const expectedKeywords = keywordsMatch
      ? keywordsMatch[1].split(",").map((k) => k.trim()).filter(Boolean)
      : [];

    const tokenize = (txt) =>
      Array.from(
        new Set(
          String(txt || "")
            .toLowerCase()
            .replace(/[^a-z0-9\s-]/g, " ")
            .split(/\s+/)
            .filter((w) => w.length > 3 && !["that", "this", "with", "from", "have", "which", "when", "where", "into", "their", "they", "what", "used", "using"].includes(w))
        )
      );

    const studentLower = studentAnswer.toLowerCase();
    const studentTokens = new Set(tokenize(studentAnswer));

    // Determine performance score based on prompt contents (preserving E2E CAP-theorem fixtures)
    const lowerPrompt = prompt.toLowerCase();
    let performanceRatio = null;

    if (lowerPrompt.includes("computer architecture performance") || lowerPrompt.includes("cpu clock cycle")) {
      performanceRatio = 0.0;
    } else if (lowerPrompt.includes("system can only have 2") || lowerPrompt.includes("cap stands for consistency")) {
      performanceRatio = 0.4;
    } else if (lowerPrompt.includes("cap theorem covers consistency and availability") || lowerPrompt.includes("missing one rubric criterion")) {
      performanceRatio = 0.6;
    } else if (lowerPrompt.includes("the cap theorem states that a distributed data store")) {
      performanceRatio = 0.95;
    }

    // Dynamic lexical + rubric overlap when not hitting the fixed CAP-theorem E2E fixtures
    const modelTokens = tokenize(modelAnswer);
    const matchedKeywords = expectedKeywords.filter((kw) => studentLower.includes(kw.toLowerCase()));
    const missingKeywords = expectedKeywords.filter((kw) => !studentLower.includes(kw.toLowerCase()));

    if (performanceRatio === null) {
      if (!studentAnswer) {
        performanceRatio = 0.0;
      } else if (expectedKeywords.length > 0) {
        const kwRatio = matchedKeywords.length / expectedKeywords.length;
        const modelOverlap = modelTokens.length > 0
          ? modelTokens.filter((t) => studentTokens.has(t)).length / Math.min(modelTokens.length, 15)
          : kwRatio;
        performanceRatio = Math.min(1.0, Math.round((0.65 * kwRatio + 0.35 * Math.min(1, modelOverlap)) * 100) / 100);
      } else if (modelTokens.length > 0) {
        const overlap = modelTokens.filter((t) => studentTokens.has(t)).length / Math.min(modelTokens.length, 15);
        performanceRatio = Math.min(1.0, Math.round(overlap * 100) / 100);
      } else {
        performanceRatio = studentAnswer.length > 60 ? 0.8 : 0.5;
      }
    }

    // Distribute marks across criteria
    let criteria = [];
    let totalAwarded = 0;

    if (parsedCriteria.length > 0) {
      criteria = parsedCriteria.map((c, idx) => {
        let itemRatio = performanceRatio;
        if (performanceRatio === 0.6 && idx === 2) {
          itemRatio = 0; // Missing 3rd criterion
        } else if (studentAnswer && !lowerPrompt.includes("cap theorem")) {
          // Score each criterion individually based on its own key terms
          const critTokens = tokenize(c.criterion);
          if (critTokens.length > 0) {
            const hits = critTokens.filter((t) => studentTokens.has(t)).length;
            const critOverlap = hits / critTokens.length;
            itemRatio = critOverlap >= 0.5 ? Math.max(0.8, performanceRatio) : critOverlap > 0 ? Math.max(0.4, performanceRatio * 0.75) : performanceRatio * 0.35;
          }
        }
        const itemAwarded = Math.min(c.maxMarks, Math.round(c.maxMarks * itemRatio * 2) / 2);
        totalAwarded += itemAwarded;
        const status = itemAwarded >= c.maxMarks ? "matched" : itemAwarded > 0 ? "partial" : "missing";
        return {
          criterion: c.criterion,
          marksAwarded: itemAwarded,
          maxMarks: c.maxMarks,
          status,
          reason:
            status === "matched"
              ? `Fully addressed "${c.criterion}".`
              : status === "partial"
              ? `Partially addressed "${c.criterion}"; key technical depth can be expanded.`
              : `Did not sufficiently address "${c.criterion}".`,
        };
      });
      totalAwarded = Math.round(criteria.reduce((sum, c) => sum + c.marksAwarded, 0) * 10) / 10;
    } else {
      const c1Max = Math.round(maxMarks * 0.5 * 10) / 10;
      const c2Max = Math.round((maxMarks - c1Max) * 10) / 10;
      const c1Awarded = Math.round(c1Max * performanceRatio * 2) / 2;
      const c2Awarded = Math.round(c2Max * performanceRatio * 2) / 2;
      totalAwarded = Math.round((c1Awarded + c2Awarded) * 10) / 10;
      criteria = [
        {
          criterion: "Conceptual Understanding",
          marksAwarded: c1Awarded,
          maxMarks: c1Max,
          status: c1Awarded >= c1Max ? "matched" : c1Awarded > 0 ? "partial" : "missing",
          reason: "Evaluated conceptual alignment with model answer.",
        },
        {
          criterion: "Technical Accuracy & Completeness",
          marksAwarded: c2Awarded,
          maxMarks: c2Max,
          status: c2Awarded >= c2Max ? "matched" : c2Awarded > 0 ? "partial" : "missing",
          reason: "Evaluated technical accuracy and key term coverage.",
        },
      ];
    }

    const percentage = Math.round((totalAwarded / maxMarks) * 100);

    const isReferenceAware = prompt.includes("REFERENCE-AWARE ADAPTIVE REVIEW");
    const refCount = (prompt.match(/HISTORICAL REFERENCE #/g) || []).length;

    const finalMatched = matchedKeywords.length > 0
      ? matchedKeywords
      : performanceRatio > 0
      ? modelTokens.filter((t) => studentTokens.has(t)).slice(0, 4)
      : [];
    const finalMissing = missingKeywords.length > 0
      ? missingKeywords
      : performanceRatio < 0.85
      ? modelTokens.filter((t) => !studentTokens.has(t)).slice(0, 3)
      : [];

    const result = {
      marksAwarded: totalAwarded,
      maxMarks,
      percentage,
      criteria,
      matchedConcepts: finalMatched,
      missingConcepts: finalMissing,
      feedback: percentage >= 80
        ? `Strong answer covering core concepts (${finalMatched.slice(0, 3).join(", ") || "key principles"}).`
        : percentage >= 40
        ? `Partial credit awarded. Covered ${finalMatched.slice(0, 2).join(", ") || "some concepts"}, but missed or under-explained: ${finalMissing.slice(0, 3).join(", ") || "supporting details"}.`
        : "Insufficient or off-topic response. Key expected concepts were not addressed.",
      confidence: 0.91,
      tokensUsed: { promptTokens: 250, completionTokens: 80, totalTokens: 330 },
    };

    if (isReferenceAware) {
      result.referenceAnalysis = {
        used: true,
        referencesConsidered: refCount,
        relevanceSummary: `Evaluated using ${refCount} historical reference(s) as evidence.`,
        interpretationGuidance: "Calibrated criteria interpretations based on reference contextual examples.",
        markTransfer: false,
      };
    }

    return result;
  }
}

export default MockLlmProvider;

