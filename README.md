
---

# Lumino: The Universal Visual Interface (UVI)
### *Powered by Gemini 3.0*

> **"The Future of APIs."** — Turning the desktop into a semantic visual space where any software can communicate with another solely through pixels.

---

## 🏆 Hackathon Submission Details

* **Project Name:** Lumino
* **Model Used:** Gemini 3.0 Flash Preview
* **Public Demo (Video):** [[Youtube Demo](https://youtu.be/nq-33PBcIPo)]

---

## 💡 The Problem
Modern software is a "Walled Garden." If App A doesn't have a public API, it cannot talk to App B.
Traditional automation tools (RPA) try to fix this with **brittle code selectors** (DOM scraping) or **fragile coordinate maps**. If a button moves 5 pixels or a class name changes, the bot breaks.

## 🚀 The Solution
**Lumino** is a desktop OS layer that uses **Gemini 3.0** as its visual cortex. It doesn't look at code; it looks at the screen like a human does.

By leveraging Gemini's multimodal vision and long-context reasoning, Lumino creates a **Universal Visual Interface (UVI)** that makes every application scriptable by default, without a single line of integration code.

---

## ✨ Key Features

### 1. 🎭 Mimic Mode (One-Shot Learning)
* **Concept:** "Watch me do it once, then do it a thousand times."
* **How it works:** The user demonstrates a task (e.g., "Copy name from PDF, paste to Excel"). Lumino records the screen, sends the video sequence to Gemini 3.0, and asks it to synthesize a generalized automation script.
* **Gemini Power:** Uses multimodal video understanding to infer intent from cursor movements.

### 2. 🌉 Phantom Bridge (Semantic Interoperability)
* **Concept:** Live translation between disconnected windows.
* **How it works:** You draw a box over a "Source" (e.g., a Legacy ERP) and a "Destination" (e.g., a modern Web Form). Lumino captures both regions and uses Gemini to semantically map the data fields.
* **Gemini Power:** Visual reasoning to understand that "Patient Name" in App A matches "Client ID" in App B, even if the layouts are completely different.

### 3. 👁️ Reality Hook (Cognitive Monitoring)
* **Concept:** An intelligent, always-on observer.
* **How it works:** Instead of checking for pixel changes, you give Lumino a prompt: *"Alert me when the server status turns red"* or *"Tell me when the market sentiment looks bearish."*
* **Gemini Power:** Uses a **Multi-Frame Buffer** and **Chain-of-Thought (CoT)** reasoning to analyze screen dynamics over time, reducing false positives.

### 4. 👻 Ghost Mode (Direct Neural Input)
* **Concept:** A "Ghost Typist" that lives in your keyboard.
* **How it works:** You focus on any text field in any app and press a hotkey (Alt+Shift+S). You type a natural language instruction (e.g., *"Write a professional rejection email based on this thread"*), and Lumino types the result directly into the active window.
* **Gemini Power:** Context-aware text generation injected via OS-level keyboard simulation.

### 5. ⏪ Rewind Mode (Visual Memory)
* **Concept:** "What did I see 10 minutes ago?"
* **How it works:** Lumino maintains a secure, local circular buffer of screen history. You can ask questions about past states, such as *"What was that flight number I looked at?"* or *"Did I already email John?"*
* **Gemini Power:** Long-context window analysis allows Gemini to "scrub" through past frames to find the answer.

### 6. 📸 Visual Mode (Instant Analysis)
* **Concept:** The "Lens" for your desktop.
* **How it works:** Instantly capture any region of your screen to ask questions, translate text, extract code, or rephrase content. It's the fastest way to get AI insight on arbitrary UI elements.
* **Gemini Power:** High-speed vision analysis for immediate Q&A.

### 7. 🧠 Neural Link (The Knowledge Drawer)
* **Concept:** The persistent "Brain" and database for your agent.
* **How it works:** A dedicated UI drawer where you can ingest raw data: `.txt`, `.md`, `.rs`, and `.ts` files. This serves as a local knowledge base that Ghost Mode and Mimic Mode use to stay grounded in your specific context.
* **Gemini Power:** Implements **Priority Reasoning**, where Gemini cross-references your ingested documentation to ensure every action or text generation is perfectly aligned with your unique project data.

---

## 🛠️ Technical Architecture

Lumino is built on a high-performance **Rust** backend with a modern **React** frontend.

* **Frontend:** React, TypeScript, Tailwind CSS, Lucide Icons.
* **Backend (Rust):**
    * **Tauri:** Lightweight application framework.
    * **Enigo:** Cross-platform input simulation (Mouse/Keyboard).
    * **WinAPI:** Low-level Windows hooks for window anchoring and Z-order traversal.
    * **Image/Scrap:** High-speed screen capture and pixel buffer management.
* **AI Engine:** Google Gemini 3.0 API (via REST).

### Why this stack?
We chose Rust for the "Reality Hook" because capturing and comparing screen buffers at 60FPS requires systems-level performance that Node.js or Python cannot match.

---

## ⚙️ Installation & Setup

**Prerequisites:**
* [Rust](https://www.rust-lang.org/tools/install) (latest stable)
* [Node.js](https://nodejs.org/) (v16+)
* Windows 10/11 (Required for WinAPI hooks)

**1. Clone the repository**
```bash
git clone [https://github.com/charusui/Lumino_Git.git](https://github.com/charusui/Lumino_Git.git)
cd Lumino_Git

```

**2. Install dependencies**

```bash
npm install

```

**3. Set up Environment Variables**
Create a `.env` file in the root directory and add your Gemini API key:

```env
GEMINI_API_KEY=your_api_key_here

```

*(Note: You must have access to the Gemini 3.0 Preview)*

**4. Run in Development Mode**

```bash
npm run tauri dev

```

**5. Build for Production**

```bash
npm run tauri build

```

---

## 📜 License

This project is licensed under the **MIT License** - see the [LICENSE](https://www.google.com/search?q=LICENSE) file for details.

---

*Built with ❤️ for the Gemini 3.0 Hackathon.*



