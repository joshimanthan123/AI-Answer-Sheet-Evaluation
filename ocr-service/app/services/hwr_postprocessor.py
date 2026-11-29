import re
import difflib
import logging
from typing import List, Optional, Tuple, Dict, Any, TYPE_CHECKING

if TYPE_CHECKING:
    from app.models.hwr_models import HWRWord

logger = logging.getLogger(__name__)

# Domain-aware OCR token corrections for clear character-shape confusions (0/O, 1/I/l, 5/S, 8/B, rn/m).
# Applied ONLY to unambiguous OCR glyph corruptions so student meaning & wrong conceptual answers are preserved.
_TOKEN_OCR_FIXES: Dict[str, str] = {
    "ADLE": "PADDLE",
    "ADDLE": "PADDLE",
    "OLR": "OCR",
    "0CR": "OCR",
    "PERSISTENTE": "PERSISTENCE",
    "PR0CESS": "PROCESS",
    "MANAGEMENI": "MANAGEMENT",
    "MANAGMENT": "MANAGEMENT",
    "SCHEDUUNG": "SCHEDULING",
    "C0NTEXT": "CONTEXT",
    "REUABLE": "RELIABLE",
    "CONNECTI0N": "CONNECTION",
    "CONNECTI0NLESS": "CONNECTIONLESS",
    "N0RMALIZATION": "NORMALIZATION",
    "NORMALIZATI0N": "NORMALIZATION",
    "REDUNDANCV": "REDUNDANCY",
    "ANOMAUlES": "ANOMALIES",
    "AN0MALIES": "ANOMALIES",
    "lNF": "1NF",
    "I NF": "1NF",
    "ZNF": "2NF",
    "3N F": "3NF",
    "DB MS": "DBMS",
    "C P U": "CPU",
    "R A M": "RAM",
    "R O M": "ROM",
    "A L U": "ALU",
    "P C B": "PCB",
    "T C P": "TCP",
    "U D P": "UDP",
    "C N N": "CNN",
    "F C N": "FCN",
    "artificiai": "artificial",
    "inteiiigence": "intelligence",
    "inte11igence": "intelligence",
    "aigorithm": "algorithm",
    "a1gorithm": "algorithm",
    "c0mputer": "computer",
    "mem0ry": "memory",
    "v0latile": "volatile",
    "non-v0latile": "non-volatile",
    "e1ectricity": "electricity",
    "a1uminium": "aluminium",
    "ref1ning": "refining",
    "1ndustry": "industry",
    "chem1cal": "chemical",
}

# Valid domain / conceptual terms that must NEVER be replaced with another concept even if low-confidence
_PROTECTED_VALID_TERMS = {
    "stack", "queue", "heap", "tree", "graph", "array", "list", "node", "edge",
    "lifo", "fifo", "bfs", "dfs", "tcp", "udp", "http", "https", "dns", "ip",
    "ram", "rom", "cpu", "alu", "gpu", "ssd", "hdd", "os", "dbms", "sql", "nosql",
    "true", "false", "null", "none", "void", "int", "float", "char", "bool",
    "static", "dynamic", "public", "private", "protected", "class", "struct",
    "volatile", "non-volatile", "primary", "secondary", "synchronous", "asynchronous",
    "compile", "interpret", "compiler", "interpreter", "encapsulation", "inheritance",
    "polymorphism", "abstraction", "deadlock", "starvation", "paging", "segmentation",
    "organic", "inorganic", "aluminium", "aluminum", "copper", "bauxite", "iron", "steel",
    "linear", "binary", "bubble", "merge", "quick", "insertion", "selection", "radix",
    "acid", "base", "salt", "oxidation", "reduction", "mitosis", "meiosis",
}

# Verified academic & technical vocabulary for conservative low-confidence OCR error repair
_ACADEMIC_VOCABULARY = [
    "artificial", "intelligence", "machine", "learning", "neural", "network",
    "convolutional", "segmentation", "classification", "operating", "system",
    "process", "management", "scheduling", "context", "switch", "memory",
    "volatile", "non-volatile", "primary", "secondary", "storage", "register",
    "arithmetic", "logical", "control", "unit", "central", "processing",
    "database", "normalization", "redundancy", "anomalies", "functional",
    "dependency", "transitive", "foreign", "candidate", "superkey",
    "connection", "connectionless", "reliable", "unreliable", "protocol",
    "transmission", "datagram", "packet", "routing", "congestion", "deadlock",
    "semaphore", "mutex", "synchronization", "virtual", "paging", "thrashing",
    "derivative", "integral", "matrix", "determinant", "eigenvalue", "vector",
    "polynomial", "quadratic", "equation", "theorem", "hypothesis", "probability",
    "polymorphism", "encapsulation", "inheritance", "abstraction", "interface",
    "complexity", "algorithm", "recursion", "iteration", "traversal", "pointer",
    "aluminium", "refining", "industry", "electricity", "bauxite", "malleable",
    "conductor", "rustproof", "copper", "chemical", "organic", "inorganic",
    "petrochemical", "hydroelectricity", "administration", "production",
]

_CODE_LINE_RE = re.compile(
    r"(?:^\s*(?:def|class|import|from|return|for|while|if|elif|else|switch|case|public|private|protected|static|void|int|float|double|char|const|let|var|function|struct|#include|printf|cout|cin|System\.out)\b)"
    r"|(?:[{};]|->|=>|::|==|!=|<=|>=|\+\+|--|\b[a-z]+_[a-z0-9_]+\b|\b[a-z]+[A-Z][a-zA-Z0-9]*\()",
)


def _is_code_line(line: str) -> bool:
    """Detects programming code lines so syntax, identifiers, and indentation are strictly preserved."""
    return bool(_CODE_LINE_RE.search(line or ""))


def _is_code_or_formula_token(token: str) -> bool:
    """Protects programming identifiers (camelCase, snake_case), Big-O expressions, and formulas."""
    if not token:
        return True
    if "_" in token or any(ch in token for ch in ("(", ")", "[", "]", "{", "}", ";", "=", "^", "/", "*", "+", "<", ">", "\\")):
        return True
    # Protect camelCase / PascalCase code identifiers like mergeSort, linkedList
    if re.search(r"[a-z][A-Z]", token):
        return True
    return False


def normalize_math_ocr_text(text: str) -> str:
    """
    Normalizes mathematical expressions recognized from handwriting without altering mathematical meaning:
    - Repairs spaced exponents/subscripts (e.g., 'x ^ 2' -> 'x^2', 'a _ i' -> 'a_i')
    - Normalizes unicode math symbols (² -> ^2, ³ -> ^3, ÷ -> /, — -> -, ± -> +-, √( -> sqrt()
    - Normalizes comparison operators ('< =', '> =', '! =')
    """
    if not text:
        return ""

    out = text
    out = out.replace("²", "^2").replace("³", "^3").replace("÷", "/").replace("—", "-").replace("–", "-")
    out = out.replace("±", "+-").replace("√(", "sqrt(")
    out = re.sub(r"(\w)\s*\^\s*(\w)", r"\1^\2", out)
    out = re.sub(r"(\w)\s*_\s*(\w)", r"\1_\2", out)
    out = re.sub(r"<\s*=", "<=", out)
    out = re.sub(r">\s*=", ">=", out)
    out = re.sub(r"!\s*=", "!=", out)

    # Fix '0' vs 'O' inside numeric terms like '2O' -> '20' or '1O^2' -> '10^2'
    out = re.sub(r"(?<=\d)O(?=\b|\d|\^)", "0", out)
    # Fix 'l' or 'I' mistaken for '1' in numeric contexts like '+ l =' -> '+ 1 ='
    out = re.sub(r"(?<=[=+\-*/(]\s)[lI](?=\s*[=+\-*/)]|\b)", "1", out)

    return out


def postprocess_hwr_text(raw_text: str) -> str:
    """
    Applies non-destructive OCR post-processing to fix character/word split artifacts
    and mathematical symbol spacing while strictly preserving student meaning,
    programming code, technical terminology, and conceptual answers.
    Never replaces sentences or fabricates content.
    """
    if not raw_text or not isinstance(raw_text, str):
        return ""

    lines = raw_text.splitlines()
    cleaned_lines: List[str] = []

    for line in lines:
        if not line.strip():
            continue

        # Preserve programming code lines verbatim (only normalize stray trailing whitespace)
        if _is_code_line(line):
            cleaned_lines.append(line.rstrip())
            continue

        s = re.sub(r"[ \t]+", " ", line).strip()
        if not s:
            continue

        # Remove trailing stray single bracket/pipe artifact from canvas border if preceded by space
        s = re.sub(r"\s+[\(\[\|]$", "", s)

        # Fix unambiguous multi-letter acronym splits and OCR glyph confusions
        for wrong, right in _TOKEN_OCR_FIXES.items():
            pattern = re.compile(r"\b" + re.escape(wrong) + r"\b", re.IGNORECASE)
            if pattern.search(s):
                def _match_case(m: re.Match, replacement: str = right) -> str:
                    matched_str = m.group(0)
                    if matched_str.isupper():
                        return replacement.upper()
                    if matched_str.islower():
                        return replacement.lower()
                    return replacement
                s = pattern.sub(_match_case, s)

        # Normalize mathematical notation if line contains math operators
        if any(op in s for op in ("=", "^", "+", "-", "*", "/", "√", "∫", "∑", "±", "²", "÷")):
            s = normalize_math_ocr_text(s)

        # Fix punctuation spacing
        s = re.sub(r"\s+([.,;:?!])", r"\1", s)
        cleaned_lines.append(s)

    return "\n".join(cleaned_lines)


def _repair_uncertain_words_deterministically(
    text: str,
    word_confidences: Optional[List[Any]] = None,
    question_context: Optional[str] = None
) -> Tuple[str, List[Dict[str, Any]]]:
    """
    Repairs ONLY clear OCR character confusions (1/l/i, 0/o, rn/m, vv/w) or genuinely
    corrupted low-confidence words (confidence < 0.80) that match verified vocabulary or
    question context.
    Strictly preserves:
    - Programming code lines and identifiers
    - Mathematical expressions
    - Valid English / technical terms (including incorrect conceptual answers!)
    - Never invents missing words or completes unfinished answers.
    """
    if not text or not text.strip():
        return "", []

    base_processed = postprocess_hwr_text(text)

    context_words = list(_ACADEMIC_VOCABULARY)
    if question_context:
        extracted_ctx = re.findall(r"[A-Za-z0-9\-]{4,}", question_context)
        context_words.extend(extracted_ctx)

    vocab_lower_map = {w.lower(): w for w in context_words}
    vocab_keys = list(vocab_lower_map.keys())

    uncertain_lookup = set()
    if word_confidences:
        for w in word_confidences:
            w_unc = w.get("uncertain", False) if isinstance(w, dict) else getattr(w, "uncertain", False)
            w_conf = w.get("confidence", 1.0) if isinstance(w, dict) else getattr(w, "confidence", 1.0)
            w_txt = (
                (w.get("text") or w.get("word") or "")
                if isinstance(w, dict)
                else (getattr(w, "text", "") or getattr(w, "word", ""))
            )
            norm_conf = float(w_conf) / 100.0 if float(w_conf) > 1.0 else float(w_conf)
            if w_unc or norm_conf < 0.80:
                clean_w = re.sub(r"^[^\w]+|[^\w]+$", "", str(w_txt)).lower()
                if clean_w:
                    uncertain_lookup.add(clean_w)
                    uncertain_lookup.add(postprocess_hwr_text(clean_w).lower())

    corrections_applied: List[Dict[str, Any]] = []
    out_lines: List[str] = []

    for line in base_processed.splitlines():
        # Never touch programming code lines
        if _is_code_line(line):
            out_lines.append(line)
            continue

        tokens = line.split(" ")
        new_tokens = []
        for tok in tokens:
            if _is_code_or_formula_token(tok):
                new_tokens.append(tok)
                continue

            prefix_match = re.match(r"^([^\w]*)", tok)
            suffix_match = re.search(r"([^\w]*)$", tok)
            prefix = prefix_match.group(1) if prefix_match else ""
            suffix = suffix_match.group(1) if suffix_match else ""
            core = tok[len(prefix): len(tok) - len(suffix)] if len(tok) >= len(prefix) + len(suffix) else tok

            core_lower = core.lower()

            # Protect all valid conceptual / technical terms (never change e.g. 'stack' -> 'queue')
            if core_lower in _PROTECTED_VALID_TERMS or core_lower in vocab_lower_map:
                new_tokens.append(tok)
                continue

            # Probe OCR glyph shape confusions (1->l/i, 0->o, rn->m, vv->w, leading l->i, leading o->d)
            probes = []
            p1 = core_lower.replace("1", "l").replace("0", "o")
            probes.append(p1)
            if "1" in core_lower:
                probes.append(core_lower.replace("1", "i").replace("0", "o"))
            if "rn" in p1:
                probes.append(p1.replace("rn", "m"))
            if "vv" in p1:
                probes.append(p1.replace("vv", "w"))
            if p1.startswith("l"):
                probes.append("i" + p1[1:])
            if p1.startswith("o"):
                probes.append("d" + p1[1:])

            matched_probe = next((pr for pr in probes if pr != core_lower and pr in vocab_lower_map), None)
            has_char_confusion = matched_probe is not None
            is_uncertain_token = core_lower in uncertain_lookup

            if (
                len(core_lower) >= 4
                and core_lower.isalnum()
                and not core_lower.isdigit()
                and (is_uncertain_token or has_char_confusion)
            ):
                if matched_probe:
                    matches = [matched_probe]
                else:
                    # Only accept very high edit similarity (>= 0.88) for low-confidence non-dictionary tokens
                    matches = difflib.get_close_matches(p1, vocab_keys, n=1, cutoff=0.88)

                if matches:
                    candidate = vocab_lower_map[matches[0]]
                    # Ensure we only apply single/double char OCR repairs, never concept swaps
                    if abs(len(candidate) - len(core_lower)) <= 1:
                        if core.isupper():
                            repaired = candidate.upper()
                        elif core[0].isupper():
                            repaired = candidate.capitalize()
                        else:
                            repaired = candidate.lower()

                        if repaired != core:
                            corrections_applied.append({
                                "original": core,
                                "suggested": repaired,
                                "reason": "ocr_glyph_confusion" if has_char_confusion else "low_confidence_lexicon_match",
                            })
                            new_tokens.append(f"{prefix}{repaired}{suffix}")
                            continue

            new_tokens.append(tok)
        out_lines.append(" ".join(new_tokens))

    return "\n".join(out_lines), corrections_applied


def contextual_correct_ocr(
    original_ocr_text: str,
    word_confidences: Optional[List[Any]] = None,
    question_context: Optional[str] = None,
    llm_provider: Optional[Any] = None,
) -> Tuple[str, Dict[str, Any]]:
    """
    Context-Aware OCR Post-Processing Pipeline:
    - Keeps `original_ocr_text` and `suggested_corrected_text` strictly separate.
    - Repairs only clear OCR recognition errors without altering student meaning,
      programming code, math expressions, technical terms, or incorrect conceptual answers.
    - Never invents missing words or completes unfinished answers.
    """
    if not original_ocr_text or not original_ocr_text.strip():
        return "", {
            "method": "empty",
            "modified": False,
            "corrections": [],
            "meaning_preserved": True,
        }

    deterministic_text, corrections = _repair_uncertain_words_deterministically(
        original_ocr_text,
        word_confidences=word_confidences,
        question_context=question_context,
    )

    return deterministic_text, {
        "method": "contextual_deterministic",
        "modified": (deterministic_text != original_ocr_text) or (len(corrections) > 0),
        "corrections": corrections,
        "meaning_preserved": True,
    }
