import time
from typing import List, Union, Dict, Any, Tuple
from app.models.hwr_models import HWRResult, HWRLine, HWRWord
from app.models.segmentation_models import SegmentedAnswer, AnswerMetadata, SegmentationResult
from app.utils.question_detector import QuestionDetector, QuestionMatch
from app.config import settings
import logging

logger = logging.getLogger("app.services.segmentation")


class AnswerSegmentationService:
    """
    Production-grade service orchestrating multi-page question header detection,
    continuation merging, word-level confidence preservation, and diagnostic warning generation.
    """

    @staticmethod
    def _build_answer(
        match: QuestionMatch,
        lines_with_meta: List[Tuple[int, int, HWRLine]],
        start_idx: int,
        end_idx: int,
        include_first_line: bool = False,
    ) -> SegmentedAnswer:
        """
        Helper method to construct a SegmentedAnswer from an accumulated block of lines.
        """
        text_lines = []
        original_lines = []
        confidences = []
        pages = []
        words_list: List[Dict[str, Any]] = []
        bboxes_list: List[Any] = []

        for page_num, _, _ in lines_with_meta:
            pages.append(page_num)

        # Include trailing answer/topic text written on the same line as the question header
        if not include_first_line and match.trailing_text and match.trailing_text.strip():
            trailing = match.trailing_text.strip()
            text_lines.append(trailing)
            original_lines.append(trailing)
            if lines_with_meta:
                header_line = lines_with_meta[0][2]
                confidences.append(header_line.confidence)
                if header_line.boundingBox:
                    bboxes_list.append(header_line.boundingBox)
                if getattr(header_line, "words", None):
                    for w in header_line.words:
                        words_list.append(w.model_dump() if hasattr(w, "model_dump") else dict(w))

        # Iterate through accumulated body lines (or all lines for no-header fallback)
        body_tuples = lines_with_meta if include_first_line else (lines_with_meta[1:] if len(lines_with_meta) > 1 else [])

        for page_num, global_idx, line in body_tuples:
            stripped = line.text.strip()
            if stripped:
                text_lines.append(stripped)
                original_lines.append(stripped)
                confidences.append(line.confidence)
                if line.boundingBox:
                    bboxes_list.append(line.boundingBox)
                if getattr(line, "words", None):
                    for w in line.words:
                        words_list.append(w.model_dump() if hasattr(w, "model_dump") else dict(w))

        avg_conf = sum(confidences) / len(confidences) if confidences else 0.0
        full_text = "\n".join(text_lines).strip()

        page_start = min(pages) if pages else 1
        page_end = max(pages) if pages else 1
        source_pages = sorted(list(set(pages))) if pages else [1]

        body_line_count = len(text_lines)

        if avg_conf >= 0.85:
            conf_level = "HIGH"
        elif avg_conf >= 0.60:
            conf_level = "MEDIUM"
        else:
            conf_level = "LOW"

        return SegmentedAnswer(
            question_number=match.question_number,
            normalized_question_number=match.normalized_question_number,
            original_header=match.original_header,
            answer_text=full_text,
            confidence=round(avg_conf, 4),
            start_line=start_idx,
            end_line=end_idx,
            metadata=AnswerMetadata(
                page_start=page_start,
                page_end=page_end,
                line_count=body_line_count,
                extra_info={
                    "word_confidence": words_list,
                    "bounding_boxes": bboxes_list,
                    "original_ocr_text": "\n".join(original_lines).strip(),
                    "header_trailing_text": match.trailing_text,
                }
            ),
            confidence_level=conf_level,
            source_pages=source_pages,
            status="READY_FOR_EVALUATION"
        )

    @classmethod
    def segment_answers(cls, hwr_input: Union[HWRResult, List[HWRResult]]) -> SegmentationResult:
        """
        Segments single or multi-page HWRResult inputs into structured question-answer blocks.
        """
        start_time = time.time()

        pages: List[HWRResult] = hwr_input if isinstance(hwr_input, list) else [hwr_input]

        # Flatten all lines across pages while tracking (page_num, 1-based global_line_idx, HWRLine)
        all_lines: List[Tuple[int, int, HWRLine]] = []
        global_idx = 1
        for page_idx, page_res in enumerate(pages, start=1):
            explicit_p = getattr(page_res, "page_number", None)
            p_num = page_idx if (len(pages) > 1 and explicit_p in (None, 1)) else (explicit_p or page_idx)
            for line in page_res.lines:
                all_lines.append((p_num, global_idx, line))
                global_idx += 1

        answers: List[SegmentedAnswer] = []
        unknown_sections: List[str] = []
        warnings: List[str] = []
        duplicate_questions: List[str] = []
        missing_questions: List[str] = []

        current_match: QuestionMatch | None = None
        current_lines: List[Tuple[int, int, HWRLine]] = []
        current_start_idx: int = 1

        unclassified_lines: List[str] = []

        for page_num, g_idx, line in all_lines:
            match = QuestionDetector.detect(line.text)
            if match:
                # Save previous question block if active
                if current_match is not None:
                    prev_end_idx = current_lines[-1][1] if current_lines else current_start_idx
                    ans = cls._build_answer(current_match, current_lines, current_start_idx, prev_end_idx)
                    answers.append(ans)

                # Start new question block
                current_match = match
                current_lines = [(page_num, g_idx, line)]
                current_start_idx = g_idx
            else:
                if current_match is not None:
                    current_lines.append((page_num, g_idx, line))
                else:
                    if line.text.strip():
                        unclassified_lines.append(line.text.strip())

        # Flush final question block
        if current_match is not None:
            last_end_idx = current_lines[-1][1] if current_lines else current_start_idx
            ans = cls._build_answer(current_match, current_lines, current_start_idx, last_end_idx)
            answers.append(ans)

        # Fallback: If no question headers were detected on the entire sheet, treat all text as Q1
        if not answers and unclassified_lines:
            fallback_match = QuestionMatch(
                question_number="1",
                normalized_question_number="Q1",
                original_header="Q1 (Auto-segmented)",
                trailing_text="",
                priority=99
            )
            ans = cls._build_answer(
                fallback_match,
                all_lines,
                1,
                len(all_lines),
                include_first_line=True,
            )
            answers.append(ans)
            warnings.append("NO_HEADERS_DETECTED: Treated entire document as Q1.")
            unclassified_lines = []

        # Handle unclassified lines before first question header
        if unclassified_lines:
            unknown_sections.extend(unclassified_lines)
            max_unclassified = getattr(settings, "SEGMENTATION_MAX_UNCLASSIFIED_LINES", 5)
            if len(unclassified_lines) > max_unclassified:
                warnings.append(
                    f"UNKNOWN_HEADER: {len(unclassified_lines)} lines appeared before the first recognized question header."
                )

        # Post-segmentation validations (duplicates, empty answers, low confidence, sequence jumps)
        seen_normalized = set()
        prev_numeric_q: int | None = None

        for ans in answers:
            norm_q = ans.normalized_question_number

            # 1. Check Duplicate Question Headers
            if norm_q in seen_normalized:
                if norm_q not in duplicate_questions:
                    duplicate_questions.append(norm_q)
                warnings.append(f"DUPLICATE_HEADER: Question {norm_q} appears multiple times.")
            seen_normalized.add(norm_q)

            # 2. Check Empty Answer
            if not ans.answer_text.strip():
                warnings.append(f"EMPTY_ANSWER: Question {norm_q} has no answer body text.")

            # 3. Check Low Confidence
            min_conf = getattr(settings, "SEGMENTATION_MIN_CONFIDENCE", 0.50)
            if ans.answer_text.strip() and ans.confidence < min_conf:
                warnings.append(
                    f"LOW_CONFIDENCE: Question {norm_q} has low OCR confidence ({ans.confidence:.2f} < {min_conf})."
                )

            # 4. Check Sequence Jump for standard numeric questions (e.g. Q1 -> Q5)
            if norm_q.startswith("Q"):
                num_part = ""
                for ch in norm_q[1:]:
                    if ch.isdigit():
                        num_part += ch
                    else:
                        break
                if num_part.isdigit():
                    curr_num = int(num_part)
                    if prev_numeric_q is not None and curr_num > prev_numeric_q + 1:
                        for missing_n in range(prev_numeric_q + 1, curr_num):
                            missing_tag = f"Q{missing_n}"
                            if missing_tag not in missing_questions:
                                missing_questions.append(missing_tag)
                        warnings.append(
                            f"NUMBER_SEQUENCE_JUMP: Jumped from Q{prev_numeric_q} to Q{curr_num}."
                        )
                    prev_numeric_q = curr_num

        elapsed = round(time.time() - start_time, 4)

        return SegmentationResult(
            answers=answers,
            duplicate_questions=duplicate_questions,
            missing_questions=missing_questions,
            unknown_sections=unknown_sections,
            warnings=warnings,
            execution_time=elapsed
        )
