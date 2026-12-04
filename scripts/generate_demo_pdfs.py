import os
import pymupdf
from PIL import Image, ImageDraw, ImageFont

OUT_DIR = os.path.join("uploads", "demo")
os.makedirs(OUT_DIR, exist_ok=True)

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\segoepr.ttf",   # Segoe Print (clean handwriting)
    r"C:\Windows\Fonts\comic.ttf",     # Comic Sans
    r"C:\Windows\Fonts\arial.ttf",     # Fallback
]

def get_font(size=24):
    for path in FONT_CANDIDATES:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()

def wrap_text(text, font, draw, max_width):
    lines = []
    for para in text.split("\n"):
        if not para.strip():
            lines.append("")
            continue
        words = para.split(" ")
        cur = ""
        for w in words:
            test = (cur + " " + w).strip()
            bbox = draw.textbbox((0, 0), test, font=font)
            if bbox[2] - bbox[0] <= max_width:
                cur = test
            else:
                if cur:
                    lines.append(cur)
                cur = w
        if cur:
            lines.append(cur)
    return lines

def render_handwritten_pdf(filename, header_title, body_text, ink_color=(24, 52, 130)):
    W, H = 1240, 1754  # ~150 DPI A4
    img = Image.new("RGB", (W, H), (252, 250, 245))
    draw = ImageDraw.Draw(img)

    # Ruled notebook lines
    for y in range(180, H - 80, 48):
        draw.line([(80, y), (W - 60, y)], fill=(210, 224, 240), width=2)
    # Red margin line
    draw.line([(130, 60), (130, H - 60)], fill=(235, 160, 160), width=3)

    title_font = get_font(28)
    body_font = get_font(23)

    draw.text((150, 75), header_title, fill=(20, 20, 40), font=title_font)
    draw.line([(150, 125), (W - 80, 125)], fill=(120, 130, 160), width=2)

    lines = wrap_text(body_text, body_font, draw, W - 230)
    y = 142
    for line in lines:
        if y > H - 100:
            break
        draw.text((150, y), line, fill=ink_color, font=body_font)
        y += 48

    out_path = os.path.join(OUT_DIR, filename)
    pdf = pymupdf.open()
    page = pdf.new_page(width=595, height=842)
    tmp_png = out_path + ".tmp.png"
    img.save(tmp_png, "PNG")
    page.insert_image(page.rect, filename=tmp_png)
    pdf.save(out_path)
    pdf.close()
    os.remove(tmp_png)
    print(f"Generated {out_path}")

if __name__ == "__main__":
    render_handwritten_pdf(
        "cn_model_answer_key.pdf",
        "CS301 Computer Networks - Official Model Answer Key",
        (
            "Q1. The OSI model has 7 layers: Physical, Data Link, Network, Transport, Session, Presentation, and Application.\n"
            "Network Layer handles logical addressing (IP), packet forwarding, and routing across networks.\n"
            "Transport Layer provides end-to-end process delivery, segmentation, flow control, and error recovery.\n\n"
            "Q2. TCP is connection-oriented, uses a 3-way handshake, guarantees reliable ordered delivery with sliding window flow control, used for HTTP and email.\n"
            "UDP is connectionless, has low overhead without handshake or retransmission, used for DNS, streaming, and VoIP.\n\n"
            "Q3. Distance Vector routing (like RIP) shares routing tables with neighbors using Bellman-Ford and hop count metric.\n"
            "Link State routing (like OSPF) floods link state advertisements to build a full topology graph and runs Dijkstra shortest path.\n\n"
            "Q4. CSMA/CD listens before transmitting, detects collisions via voltage spikes, sends a jam signal, and applies binary exponential backoff.\n"
            "IEEE 802.11 Wi-Fi avoids collision detection because wireless radios cannot transmit and listen simultaneously and face the hidden terminal problem; it uses CSMA/CA with RTS/CTS."
        ),
        ink_color=(20, 20, 20),
    )

    render_handwritten_pdf(
        "cn_student_aarav_22CE001.pdf",
        "Student: Aarav Patel (22CE001) | CS301 Computer Networks",
        (
            "Q1. The OSI model consists of 7 layers: Physical, Data Link, Network, Transport, Session, Presentation, and Application.\n"
            "The Network layer manages logical IP addressing, packet forwarding, and routing between subnets.\n"
            "The Transport layer ensures end-to-end delivery, segmentation, flow control, and error recovery.\n\n"
            "Q2. TCP is a connection-oriented protocol using a 3-way handshake, reliable ordered delivery, and sliding window flow control for HTTP.\n"
            "UDP is connectionless with low overhead and no handshake, ideal for VoIP, DNS, and live streaming.\n\n"
            "Q3. Distance Vector routing such as RIP exchanges neighbor tables using Bellman-Ford and hop count.\n"
            "Link State routing such as OSPF floods link state packets across the network and computes shortest paths with Dijkstra.\n\n"
            "Q4. CSMA/CD senses the carrier, detects collisions on Ethernet, transmits a jam signal, and waits with binary exponential backoff.\n"
            "Wi-Fi 802.11 uses CSMA/CA instead of collision detection because wireless transceivers cannot listen while transmitting and due to hidden terminals."
        ),
    )

    render_handwritten_pdf(
        "cn_student_diya_22CE002.pdf",
        "Student: Diya Mehta (22CE002) | CS301 Computer Networks",
        (
            "Q1. The OSI model has 7 layers from Physical to Application. Network layer does IP logical addressing and routing.\n"
            "Transport layer handles end-to-end communication, segmentation, and flow control.\n\n"
            "Q2. TCP is connection-oriented with 3-way handshake and reliable ordered delivery for HTTP.\n"
            "UDP is connectionless and fast with low overhead, used in DNS and video streaming.\n\n"
            "Q3. Distance Vector like RIP shares tables with neighbors using Bellman-Ford.\n"
            "Link State like OSPF floods topology updates and uses Dijkstra shortest path algorithm.\n\n"
            "Q4. CSMA/CD detects collisions on wired Ethernet and backs off exponentially. Wi-Fi uses CSMA/CA with RTS/CTS because of hidden terminal problem."
        ),
    )

    render_handwritten_pdf(
        "cn_student_rohan_22CE003.pdf",
        "Student: Rohan Verma (22CE003) | CS301 Computer Networks",
        (
            "Q1. OSI model has 7 layers. The Network layer is responsible for IP addressing and routing packets.\n\n"
            "Q2. TCP is reliable and uses a 3-way handshake. UDP is faster and connectionless.\n\n"
            "Q3. RIP uses Distance Vector routing with hop count. OSPF is another routing protocol."
        ),
    )

    render_handwritten_pdf(
        "cn_student_priya_22CE004.pdf",
        "Student: Priya Nair (22CE004) | CS301 Computer Networks",
        (
            "Q1. OSI 7 layers: Physical, Data Link, Network, Transport, Session, Presentation, Application. Network handles IP routing; Transport handles reliable end-to-end flow control.\n\n"
            "Q2. TCP uses 3-way handshake, sliding window, and reliable delivery. UDP is connectionless for VoIP and DNS.\n\n"
            "Q3. Distance Vector (RIP) uses Bellman-Ford hop counts. Link State (OSPF) floods LSAs and runs Dijkstra.\n\n"
            "Q4. CSMA/CD detects collisions and uses exponential backoff. 802.11 Wi-Fi uses CSMA/CA due to hidden terminals."
        ),
    )

    render_handwritten_pdf(
        "cn_student_kabir_22CE005.pdf",
        "Student: Kabir Joshi (22CE005) | CS301 Computer Networks",
        "Scanned sheet illegible / corrupted upload sample.",
        ink_color=(240, 240, 240),
    )

    for yr in ["2023", "2024", "2025"]:
        render_handwritten_pdf(
            f"cn_prev_ref_{yr}.pdf",
            f"Previous Year Reference Answer Sheet ({yr}) - CS301 Computer Networks",
            (
                "Q1. Seven OSI layers with Network layer IP routing and Transport layer end-to-end reliability and flow control.\n"
                "Q2. TCP connection-oriented 3-way handshake vs UDP connectionless low-overhead datagrams.\n"
                "Q3. Distance Vector (RIP, Bellman-Ford) vs Link State (OSPF, Dijkstra).\n"
                "Q4. CSMA/CD collision detection + exponential backoff vs 802.11 CSMA/CA hidden terminal mitigation."
            ),
            ink_color=(40, 40, 40),
        )

