import { useState, useEffect, useRef } from "react";
import "./App.css";
import { invoke } from "@tauri-apps/api/core";
import { listen, UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { 
  Search, Zap, Ghost, Eye, Database, Layers, Clock, Send, Loader2, X, Minus, BellRing, 
  FileText, Trash2, Play, Upload, ChevronRight, ChevronLeft, Save, Edit2, Check, Disc, 
  Crop, Camera, RefreshCw, CheckCircle2, MousePointerClick, Lock, Unlock
} from "lucide-react";
import clsx from "clsx";

type AppMode = 'visual' | 'ghost' | 'mimic' | 'reality' | 'phantom' | 'rewind';
interface BoxCoords { x: number; y: number; w: number; h: number; }

interface PhantomBridge {
    id: string;
    label: string;
    sourceHwnd: number;
    sourceRectRelative: BoxCoords; 
    destHwnd: number;
    destRectRelative: BoxCoords;   
    buttonRectRelative: BoxCoords; 
    prompt: string;
}


function App() {
  const [query, setQuery] = useState("");
  const [isProcessing, setIsProcessing] = useState(false);
  const [lastScreenshot, setLastScreenshot] = useState<string | null>(null);
  const [aiResponse, setAiResponse] = useState<string | null>(null);
  const [mode, setMode] = useState<AppMode>('visual'); 
  const [isPassthrough, setIsPassthrough] = useState(false); 
   
  const modeRef = useRef<AppMode>('visual');
  const ignoreInputRef = useRef(false);
  const mainInputRef = useRef<HTMLInputElement>(null);

  // --- Visual Crop State ---
  const [visualCrop, setVisualCrop] = useState<BoxCoords | null>(null);
  const [isVisualDrawing, setIsVisualDrawing] = useState(false);
  const visualImageRef = useRef<HTMLImageElement>(null);
  const visualStartPos = useRef({ x: 0, y: 0 });

  const [showGhostOverlay, setShowGhostOverlay] = useState(false);
   
  // --- REALITY HOOK STATE ---
  const [isWatching, setIsWatching] = useState(false);
  const [hasTriggered, setHasTriggered] = useState(false); 
  const [isRewindActive, setIsRewindActive] = useState(false);
  const rewindIntervalRef = useRef<number | null>(null);
  const [isDrawing, setIsDrawing] = useState(false);
  const [startPos, setStartPos] = useState({ x: 0, y: 0 });
  const [selectionBox, setSelectionBox] = useState<BoxCoords | null>(null);
   
  const [isMimicRecording, setIsMimicRecording] = useState(false);
  const [isMimicRunning, setIsMimicRunning] = useState(false);
  const [mimicContext, setMimicContext] = useState("");
  const mimicLoopRef = useRef<boolean>(false); 

  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [brainText, setBrainText] = useState(""); 
  const [brainItems, setBrainItems] = useState<string[]>([]); 
  const [editingIndex, setEditingIndex] = useState<number | null>(null); 
  const [editText, setEditText] = useState(""); 
  const fileInputRef = useRef<HTMLInputElement>(null);
  const ghostLock = useRef(false);
  const [ghostText, setGhostText] = useState(""); 
  const ghostTextRef = useRef<HTMLParagraphElement>(null);
  const appWindow = getCurrentWindow();
  const lastTriggerTime = useRef(0); 

  const [phantomBridges, setPhantomBridges] = useState<PhantomBridge[]>([]);
  const [creationStep, setCreationStep] = useState<CreationStep>('idle');
// Added 'naming' step
  type CreationStep = 'idle' | 'drawing_source' | 'drawing_dest' | 'drawing_button' | 'naming';

  const [tempSourceData, setTempSourceData] = useState<{hwnd: number, rect: BoxCoords} | null>(null);
// NEW: Store Dest info while we wait for user to type the prompt
  const [tempDestData, setTempDestData] = useState<{hwnd: number, rect: BoxCoords} | null>(null);

  const [bridgeBounds, setBridgeBounds] = useState<{ [id: string]: BoxCoords }>({});

  const [tempButtonData, setTempButtonData] = useState<BoxCoords | null>(null);
  

  useEffect(() => { modeRef.current = mode; }, [mode]);
  useEffect(() => { refreshBrain(); }, []);

  const refreshBrain = async () => {
      try {
          const items = await invoke<string[]>("get_knowledge");
          setBrainItems(items);
      } catch(e) { console.error(e); }
  };

  useEffect(() => { 
      return () => {
          stopWatching(); 
          mimicLoopRef.current = false; 
          setIsMimicRunning(false);
      }
  }, [mode]);

  // --- PHANTOM UI TRACKING LOOP (30FPS) ---
  // Handles high-DPI scaling so buttons stay anchored correctly

  // Calculates ABSOLUTE position for rendering
  useEffect(() => {
    if (phantomBridges.length === 0) return;

    const scale = window.devicePixelRatio || 1; 

    const intervalId = setInterval(async () => {
        const newBounds: { [id: string]: BoxCoords } = {};
        let hasChanges = false;

        for (const bridge of phantomBridges) {
            try {
                // 1. Get Destination Window Position
                const winPos = await invoke<{ x: number, y: number }>("get_window_pos", { hwnd: bridge.destHwnd });
                
                // 2. Convert to Logical Pixels (CSS)
                const winX = winPos.x / scale;
                const winY = winPos.y / scale;

                // ... inside the loop ...
                
                // FIX: Use buttonRectRelative for placement
                const absX = winX + bridge.buttonRectRelative.x;
                const absY = winY + bridge.buttonRectRelative.y;

                newBounds[bridge.id] = {
                    x: absX,
                    y: absY,
                    w: bridge.buttonRectRelative.w,
                    h: bridge.buttonRectRelative.h
                };
                hasChanges = true;
            } catch (e) {
                // Window might be closed/minimized
            }
        }

        if (hasChanges) {
             setBridgeBounds(newBounds);
        }
    }, 32); // 30 FPS

    return () => clearInterval(intervalId);
  }, [phantomBridges]);

  useEffect(() => {
      if (ghostTextRef.current) {
          ghostTextRef.current.scrollTop = ghostTextRef.current.scrollHeight;
      }
  }, [ghostText]);

  // Sync Passthrough state with Rust backend
  useEffect(() => {
      invoke("set_passthrough", { enabled: isPassthrough })
        .catch(e => console.error("Passthrough error:", e));
  }, [isPassthrough]);

  const handleModeSwitch = async (newMode: AppMode) => {
      if (mode === newMode) return;
      setHasTriggered(false); // Reset alert on mode switch
      setIsPassthrough(false); // Always reset click-through on mode change
      
      // 1. Handle Overlay Logic
      const isOverlayMode = newMode === 'reality' || newMode === 'phantom';
      const wasOverlayMode = mode === 'reality' || mode === 'phantom';

      try {
        if (isOverlayMode && !wasOverlayMode) {
            await invoke("enter_overlay_mode");
        } else if (!isOverlayMode && wasOverlayMode) {
            await invoke("exit_overlay_mode");
        }
      } catch (e) { console.error("Overlay toggle failed:", e); }

      // 2. Standard State Reset
      setMode(newMode);
      modeRef.current = newMode; 
      setShowGhostOverlay(false); 
      setQuery("");
      setGhostText(""); 
      setLastScreenshot(null);
      setSelectionBox(null);
      setVisualCrop(null);
      setIsProcessing(false);
      setAiResponse(null); 
      
      // 3. Set Context Text & Initialize States
      switch (newMode) {
          case 'visual': 
              setAiResponse("Ready. Capture, then draw a box to focus (optional)."); 
              break;
          case 'ghost': 
              setAiResponse(null); 
              break; 
          case 'mimic': 
              setAiResponse("Mimic Engine ready. Alt+R to Learn, Alt+P to Run Batch."); 
              break;
          case 'reality': 
              setAiResponse("OVERLAY ACTIVE. Draw a box on your screen to monitor."); 
              break;
          case 'phantom': 
              // Explicitly start the Step 1 flow here
              setAiResponse("UNIVERSAL BRIDGE. Step 1: Draw a box over the SOURCE data."); 
              setCreationStep('drawing_source'); 
              break;
          case 'rewind': 
              setAiResponse("Rewind History. Search past frames."); 
              break;
      }
  };

  useEffect(() => {
      const unlistenPromises: Promise<UnlistenFn>[] = [];

      const addListener = (event: string, handler: (e: any) => void) => {
          const promise = listen(event, handler);
          unlistenPromises.push(promise);
      };

// ROBUST SHORTCUT HANDLER (Prevents getting stuck hidden)
      addListener('trigger-ask', async () => {
          // 1. Safety Check: If we are already doing something, IGNORE this keypress.
          if (isProcessing || ignoreInputRef.current) {
              console.log("⚠️ Skipping Alt+S (Already busy)");
              return;
          }

          console.log("📸 Starting Capture Sequence...");
          ignoreInputRef.current = true; // Lock
          setIsProcessing(true); // Lock UI
          
          setMode('visual');
          setAiResponse("Capturing...");

          try {
             // 2. Hide Window
             await appWindow.hide(); 
             
             // 3. Wait for animation (500ms is safer than 250ms)
             await new Promise(r => setTimeout(r, 500));

             // 4. Capture with a timeout race (Don't let it hang forever)
             // If capture takes longer than 3 seconds, we give up so the window comes back.
             const capturePromise = invoke<string>("capture_screen", { x: 0, y: 0, w: 0, h: 0 });
             const timeoutPromise = new Promise<string>((_, reject) => 
                 setTimeout(() => reject(new Error("Capture Timed Out")), 3000)
             );

             const frame = await Promise.race([capturePromise, timeoutPromise]);
             
             // 5. Update State
             if (frame && frame.length > 100) {
                 setLastScreenshot(frame);
                 setAiResponse("Captured. Crop (optional) or Ask.");
                 setQuery("");
                 setGhostText("");
             } else {
                 throw new Error("Empty image received");
             }
             
          } catch(e) {
             console.error("💥 Capture Error:", e);
             setAiResponse("Capture Failed. Try manual button.");
          } finally {
             // 6. ALWAYS Show Window (This runs success OR fail)
             console.log("👋 Showing Window...");
             await appWindow.show();
             await appWindow.setFocus();
             
             // Unlock after a brief cooldown
             setTimeout(() => {
                 ignoreInputRef.current = false;
                 setIsProcessing(false);
             }, 500);
          }
      });

      addListener('trigger-insert', () => {
          if (modeRef.current !== 'mimic') setMode('ghost');
          setShowGhostOverlay(true); 
          setQuery("");
          setGhostText(""); 
          setLastScreenshot(null);
          setAiResponse(null);
          setIsDrawerOpen(false); 
      });
      
      addListener('trigger-mimic', () => handleModeSwitch('mimic'));

      // LISTEN FOR ALT+T SHORTCUT
      addListener('trigger-toggle-passthrough', () => {
          console.log("Shortcut Triggered: Toggle Passthrough");
          setIsPassthrough(prev => !prev);
      });

      addListener('trigger-record', async () => {
          if (modeRef.current === 'mimic') {
              setIsMimicRecording(prev => {
                  const newState = !prev;
                  if (newState) {
                      setAiResponse("🔴 LEARNING MODE: Type 1 example action...");
                      setMimicContext(""); 
                      invoke("start_ghost_listening");
                  } else {
                      setAiResponse("⚪ PATTERN SAVED. Press Alt+P to Run Batch.");
                      invoke("stop_ghost_listening");
                  }
                  return newState;
              });
          } else {
              setMode('rewind');
              setShowGhostOverlay(false);
              setIsRewindActive(prev => !prev);
          }
      });

      addListener('trigger-automation', async () => {
          if (modeRef.current === 'mimic') {
              const now = Date.now();
              if (now - lastTriggerTime.current < 1000) {
                  console.warn("⚠️ Ignoring double trigger (Debounced)");
                  return;
              }
              lastTriggerTime.current = now;

              if (mimicLoopRef.current) return;

              setIsMimicRunning(true);
              mimicLoopRef.current = true;
              setAiResponse("🚀 STARTING BATCH ANALYSIS...");
              
              runBatchAutomation(); 
          }
      });

      addListener('ghost-typing-update', (event: any) => {
          setGhostText(event.payload);
      });

      addListener('reality-trigger', () => {
          // UI UPDATE: Instantly show calm green alert
          setHasTriggered(true);
          setAiResponse("🚨 TRIGGERED!");
          appWindow.unminimize();
          appWindow.setFocus();
          appWindow.requestUserAttention(2);
          const audio = new Audio("https://actions.google.com/sounds/v1/alarms/beep_short.ogg");
          audio.play().catch(e => console.error("Audio play failed", e));
      });

      addListener('ghost-cancelled', () => {
          console.log("Ghost Cancelled (ESC)");
          setShowGhostOverlay(false); 
          setGhostText("");
          ghostLock.current = false; 
          mimicLoopRef.current = false;
          setIsMimicRunning(false);
          setIsMimicRecording(false);
          invoke("stop_ghost_listening");
          setAiResponse("🛑 STOPPED (ESC)");
      });

      addListener('ghost-captured-input', async (event: any) => {
          if (modeRef.current === 'mimic') {
               setMimicContext(event.payload);
               setAiResponse("Context Captured. Press Alt+R to stop recording.");
          } else {
               if (ghostLock.current) return;
               ghostLock.current = true; 
               setQuery(event.payload);
               setGhostText(event.payload); 
               await handleGhostAction(event.payload);
          }
      });

      return () => {
          unlistenPromises.forEach(p => p.then(unlisten => unlisten()));
      };
  }, []);

  // --- VISUAL CROP HANDLERS ---
  const handleVisualMouseDown = (e: React.MouseEvent) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      visualStartPos.current = { x, y };
      setIsVisualDrawing(true);
      setVisualCrop({ x, y, w: 0, h: 0 });
  };

  const handleVisualMouseMove = (e: React.MouseEvent) => {
      if (!isVisualDrawing) return;
      e.preventDefault();
      const rect = e.currentTarget.getBoundingClientRect();
      const currentX = e.clientX - rect.left;
      const currentY = e.clientY - rect.top;
      
      const width = currentX - visualStartPos.current.x;
      const height = currentY - visualStartPos.current.y;

      setVisualCrop({
          x: width > 0 ? visualStartPos.current.x : currentX,
          y: height > 0 ? visualStartPos.current.y : currentY,
          w: Math.abs(width),
          h: Math.abs(height)
      });
  };

  const handleVisualMouseUp = () => {
      setIsVisualDrawing(false);
      if (visualCrop && (visualCrop.w < 10 || visualCrop.h < 10)) {
          setVisualCrop(null); 
      }
  };

  // --- HELPER: Crop Image Base64 ---
  const getCroppedImage = async (originalBase64: string, crop: BoxCoords): Promise<string> => {
      return new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
              if (!visualImageRef.current) { resolve(originalBase64); return; }
              
              const displayedWidth = visualImageRef.current.width;
              const displayedHeight = visualImageRef.current.height;
              const scaleX = img.naturalWidth / displayedWidth;
              const scaleY = img.naturalHeight / displayedHeight;

              const imgRect = visualImageRef.current.getBoundingClientRect();
              const containerRect = visualImageRef.current.parentElement?.getBoundingClientRect();
              
              const offsetX = containerRect ? (imgRect.left - containerRect.left) : 0;
              const offsetY = containerRect ? (imgRect.top - containerRect.top) : 0;

              const relativeX = crop.x - offsetX;
              const relativeY = crop.y - offsetY;

              const canvas = document.createElement('canvas');
              canvas.width = crop.w * scaleX;
              canvas.height = crop.h * scaleY;
              const ctx = canvas.getContext('2d');
              
              if (!ctx) { resolve(originalBase64); return; }

              ctx.drawImage(
                  img,
                  relativeX * scaleX, relativeY * scaleY, 
                  crop.w * scaleX, crop.h * scaleY,        
                  0, 0,                                   
                  canvas.width, canvas.height              
              );

              resolve(canvas.toDataURL('image/png'));
          };
          img.src = originalBase64;
      });
  };

  // --- BATCH AUTOMATION LOGIC ---
  const runBatchAutomation = async () => {
      if (!mimicLoopRef.current) return;
      
      setIsProcessing(true);

      try {
          const base64Image = await invoke<string>("capture_screen", { x: 0, y: 0, w: 0, h: 0 });
          
          const finalPrompt = 
              "CONTEXT: The user is filling a table. They manually typed: '" + (mimicContext || "") + "' for the first row.\n" +
              "TASK: Apply that SAME logic/pattern to the subsequent rows visible in the image.\n" +
              "INSTRUCTION: Return a JSON Array of the text that should be typed for the remaining rows.\n" +
              "RULES:\n" +
              "1. Stop immediately if the list of names ends.\n" +
              "2. Do NOT output empty strings.\n" +
              "3. TRANSFORM the data (e.g., if Name is 'Mary', output 'mary@email.com', NOT 'Mary', and do not add numbers unless the example used them).\n" +
              "4. Output STRICTLY JSON: [\"text1\", \"text2\"]. No chatting.\n";
          
          console.log("Asking Gemini for Batch Plan..."); 

          const answer = await invoke<string>("ask_gemini", { 
              images: [base64Image], 
              userPrompt: finalPrompt 
          });

          const jsonMatch = answer.match(/\[[\s\S]*\]/); 
          let actionList: string[] = [];
          
          if (jsonMatch) {
              try {
                  actionList = JSON.parse(jsonMatch[0]);
              } catch (e) {
                  console.error("JSON Parse Failed");
                  setAiResponse("Error: Invalid JSON.");
                  setIsProcessing(false);
                  return;
              }
          } else {
              setAiResponse("Error: No actions generated.");
              setIsProcessing(false);
              return;
          }

          setAiResponse(`⚡ Analyzing ${actionList.length} potential actions...`);
          setAiResponse("🙈 Hiding window to type...");
          
          await appWindow.minimize();
          await new Promise(resolve => setTimeout(resolve, 500));

          let executedCount = 0;
          const executedHistory = new Set<string>();
          if (mimicContext) executedHistory.add(mimicContext.trim());

          for (let action of actionList) {
              if (!mimicLoopRef.current) break; 
              if (!action || action.trim().length < 2) continue;
              if (action.includes("Here is") || action.split(' ').length > 4) continue;
              if (mimicContext.includes("@") && !action.includes("@")) continue;

              let cleanOutput = action.replace(/\[\[ENTER\]\]/g, "").replace(/\[\[TAB\]\]/g, "").trim();

              if (executedHistory.has(cleanOutput)) continue;
              executedHistory.add(cleanOutput);

              const command = `${cleanOutput}[[ENTER]]`;
              console.log(`Executing: ${command}`);
              await invoke("ghost_type", { text: command });
              
              executedCount++;
              await new Promise(resolve => setTimeout(resolve, 800));
          }

          ignoreInputRef.current = true;
          console.log("🔒 Input Locked");

          await appWindow.unminimize();
          await appWindow.setFocus();

          setTimeout(() => mainInputRef.current?.focus(), 50);

          if (mimicLoopRef.current) {
              setAiResponse(`✅ Batch Complete. Processed ${executedCount} rows.`);
              setIsMimicRunning(false); 
              mimicLoopRef.current = false;
          }

      } catch (e) {
          console.error("Batch Error:", e);
          setAiResponse("Batch Error: " + e);
          mimicLoopRef.current = false;
          setIsMimicRunning(false);
          
          ignoreInputRef.current = true;
          await appWindow.unminimize();
          await appWindow.setFocus();
      } finally {
          setTimeout(() => {
             ignoreInputRef.current = false;
             setIsProcessing(false); 
             console.log("🔓 Input Unlocked");
          }, 1500);
      }
  };

  // --- PHANTOM CLICK LOGIC WITH CLICK-THROUGH FIX ---

  const handleGhostAction = async (inputPrompt: string) => {
      if (!inputPrompt || inputPrompt.trim() === "") {
        console.warn("Skipping empty ghost action");
        ghostLock.current = false;
        setShowGhostOverlay(false);
        return;
      }

      setIsProcessing(true);
      try {
          const base64Image = await invoke<string>("capture_screen", { x: 0, y: 0, w: 0, h: 0 });
          const currentMode = modeRef.current; 
          let systemInstruction = "";
          let finalPrompt = "";

          if (currentMode === 'mimic') {
             systemInstruction = 
              "You are an Intelligent Data Entry Agent. " +
              "1. Find the active cursor. " +
              "2. Read the source data next to it. " +
              "3. Execute the user's requested logic on THAT source data. " +
              "OUTPUT: Raw keystrokes only using [[TAB]]/[[ENTER]].";
             finalPrompt = `${systemInstruction} \n\n User Request: ${inputPrompt}`;
          } else {
             systemInstruction = "You are a Ghost Typist. Output ONLY the raw answer to the user's request. Do not output coordinates or JSON. Do not use Markdown.";
             finalPrompt = `${systemInstruction} \n\n User Request: ${inputPrompt}`;
          }

          const answer = await invoke<string>("ask_gemini", { 
              images: [base64Image], 
              userPrompt: finalPrompt 
          });

          await invoke("ghost_type", { text: answer });
          
          setAiResponse(currentMode === 'mimic' ? "Mimic Action Executed." : "Ghost Task Complete.");
          setGhostText(""); 
          setShowGhostOverlay(false);
          setLastScreenshot(null);
          
      } catch (e) {
          console.error(e);
          setAiResponse("Error: " + e);
          setShowGhostOverlay(false);
          setLastScreenshot(null); 
      } finally {
          setIsProcessing(false);
          ghostLock.current = false; 
      }
  };


const handleBridgeClick = async (bridge: PhantomBridge) => {
    setIsProcessing(true);
    setAiResponse(`Activated Bridge: "${bridge.label}"...`);
    
    // Save state to restore later
    const wasPassthrough = isPassthrough;

    try {
        // 1. Capture Context
        const base64Image = await invoke<string>("capture_screen", { x: 0, y: 0, w: 0, h: 0 });
        
        // Calculate absolute coordinates of the Destination Box to guide the AI
        const scale = window.devicePixelRatio || 1;
        const winPos = await invoke<{ x: number, y: number }>("get_window_pos", { hwnd: bridge.destHwnd });
        
        // Logical Screen Coordinates of the Destination Form
        const destAbsX = (winPos.x / scale) + bridge.destRectRelative.x;
        const destAbsY = (winPos.y / scale) + bridge.destRectRelative.y;
        
        // 2. Vision Analysis - Updated Prompt with Context
        const systemInstruction = 
        "You are an Autonomous GUI Agent. You have been given a screenshot containing a SOURCE region and a DESTINATION region.\n" +
        "Your Goal: Transfer data from the Source to the Destination.\n" +
        "\n" +
        `CONTEXT: The Destination Form is located approximately at X:${Math.round(destAbsX)}, Y:${Math.round(destAbsY)} (Width: ${Math.round(bridge.destRectRelative.w)}, Height: ${Math.round(bridge.destRectRelative.h)}).\n` +
        "CRITICAL RULE: The User has likely clicked the FIRST field. Use '[[TAB]]' to move to subsequent fields.\n" +
        "\n" +
        "INSTRUCTIONS:\n" +
        "1. Analyze the text/data in the source region.\n" +
        "2. Map that data to the fields visible in the Destination region.\n" +
        "3. Return a JSON ARRAY of actions.\n" +
        "4. Supported Actions: 'click' (needs x,y), 'type' (needs text - use [[TAB]] to move), 'wait' (ms).\n" +
        "EXAMPLE OUTPUT:\n" +
        "[\n" +
        "  { \"action\": \"click\", \"x\": 1200, \"y\": 300, \"reason\": \"Focus First Field\" },\n" +
        "  { \"action\": \"type\", \"text\": \"Item-4090[[TAB]]\" },\n" +
        "  { \"action\": \"type\", \"text\": \"15[[TAB]]\" },\n" +
        "  { \"action\": \"type\", \"text\": \"$1200.00[[ENTER]]\" }\n" +
        "]\n" + 
        "IMPORTANT: Return ONLY the JSON Array. No markdown.";
        
        const finalPrompt = `${systemInstruction} \n\n User Goal: ${bridge.prompt}`;
        
        const rawAnswer = await invoke<string>("ask_gemini", { images: [base64Image], userPrompt: finalPrompt });

        // 3. Parse and Execute
        const jsonMatch = rawAnswer.match(/\[[\s\S]*\]/);
        
        if (jsonMatch) {
          const steps = JSON.parse(jsonMatch[0]);
          setAiResponse(`Executing ${steps.length} steps...`);
          
          for (const step of steps) {
              if (step.action === "click" && step.x && step.y) {
                  const clickX = Math.round(step.x);
                  const clickY = Math.round(step.y);
                  
                  // Unlock Overlay -> Click -> Lock Overlay
                  await invoke("set_passthrough", { enabled: true });
                  await new Promise(r => setTimeout(r, 50)); 
                  await invoke("ghost_click", { x: clickX, y: clickY });
                  await invoke("set_passthrough", { enabled: false });
                  
                  await new Promise(r => setTimeout(r, 300)); // Wait for UI focus
              } 
              else if (step.action === "type" && step.text) {
                  await invoke("ghost_type", { text: step.text });
                  await new Promise(r => setTimeout(r, 100));
              }
              else if (step.action === "wait") {
                  await new Promise(r => setTimeout(r, step.duration || 500));
              }
          }
          setAiResponse("Transfer Complete.");
        } else {
           setAiResponse("Error: AI didn't return a valid plan.");
        }
    } catch (e) { 
        setAiResponse("Bridge Error: " + e); 
    } finally { 
        await invoke("set_passthrough", { enabled: wasPassthrough });
        setIsProcessing(false); 
    }
};

  useEffect(() => {
      if (isRewindActive) {
          rewindIntervalRef.current = window.setInterval(async () => {
              try { await invoke("save_rewind_frame"); } catch(e) { console.error(e); }
          }, 1000);
      } else {
          if (rewindIntervalRef.current) clearInterval(rewindIntervalRef.current);
      }
      return () => { if (rewindIntervalRef.current) clearInterval(rewindIntervalRef.current); };
  }, [isRewindActive]);

  const stopWatching = async () => {
    try { await invoke("stop_reality_hook"); } catch(e) { console.error(e); }
    setIsWatching(false);
    setHasTriggered(false);
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    // BLOCK INTERACTION IF PASSTHROUGH IS ON
    if (isPassthrough) return;

    if (mode !== 'reality' && mode !== 'phantom') return;
    if (isDrawerOpen && e.clientX < 320) return; 
    setIsDrawing(true);
    setStartPos({ x: e.clientX, y: e.clientY });
    setSelectionBox({ x: e.clientX, y: e.clientY, w: 0, h: 0 });
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!isDrawing || (mode !== 'reality' && mode !== 'phantom')) return;
    const w = e.clientX - startPos.x;
    const h = e.clientY - startPos.y;
    setSelectionBox({
        x: w > 0 ? startPos.x : e.clientX,
        y: h > 0 ? startPos.y : e.clientY,
        w: Math.abs(w),
        h: Math.abs(h)
    });
  };

  const handleMouseUp = () => {
    setIsDrawing(false);
    if (selectionBox && (selectionBox.w < 10 || selectionBox.h < 10)) {
        setSelectionBox(null);
    }
  };

  const triggerFileUpload = () => { fileInputRef.current?.click(); };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      setIsProcessing(true); setAiResponse("Ingesting file...");
      const reader = new FileReader();
      reader.onload = async (event) => {
          const text = event.target?.result as string;
          try {
              await invoke<string>("add_knowledge", { 
                  text: `FILE: ${file.name}\nCONTENT:\n${text}` 
              });
              refreshBrain();
              setAiResponse("File added to brain.");
          } catch (err) { setAiResponse("Failed: " + err); } 
          finally { setIsProcessing(false); }
      };
      reader.readAsText(file);
  };

  const handleManualFeed = async () => {
      if (!brainText) return; 
      setIsProcessing(true);
      try {
          await invoke<string>("add_knowledge", { text: brainText });
          setBrainText(""); 
          refreshBrain(); 
          setAiResponse("Memory saved.");
      } catch (e) { setAiResponse("Error: " + e); }
      finally { setIsProcessing(false); }
  };

  const startEditing = (index: number, currentText: string) => {
      setEditingIndex(index);
      setEditText(currentText);
  };

  const saveEdit = async (index: number) => {
      try {
          await invoke("update_knowledge", { index, newText: editText });
          setEditingIndex(null);
          setEditText("");
          refreshBrain();
      } catch (e) { console.error(e); }
  };

  const handleDeleteItem = async (index: number) => {
      try {
          await invoke("delete_knowledge", { index });
          refreshBrain();
      } catch(e) { console.error(e); }
  };

  const handleClearBrain = async () => {
    try {
        await invoke<string>("clear_knowledge");
        refreshBrain();
        setAiResponse("Brain wiped.");
    } catch (e) { console.error(e); }
  }

  const handleDeletePhantom = (id: string, e: React.MouseEvent) => {
    e.stopPropagation(); 
    setPhantomBridges(prev => prev.filter(b => b.id !== id));
    };

  const handleAction = async () => {
    if (ignoreInputRef.current) {
        console.log("🛑 Action blocked by Input Lock");
        return;
    }
    
    if (isProcessing) return;

    if (isWatching) {
        stopWatching(); setAiResponse("Reality Hook Stopped."); return;
    }


    // --- PHANTOM BRIDGE CREATION LOGIC ---
if (mode === 'phantom') {
    // CASE 4: FINALIZING (Naming Step)
    if (creationStep === 'naming') {
        if (!tempSourceData || !tempDestData || !tempButtonData) { 
            setCreationStep('drawing_source'); 
            return; 
        }

        const label = query || "Transfer Data";
        
        const newBridge: PhantomBridge = {
            id: Date.now().toString(),
            label: label,
            prompt: label, 
            sourceHwnd: tempSourceData.hwnd,
            sourceRectRelative: tempSourceData.rect,
            destHwnd: tempDestData.hwnd,
            destRectRelative: tempDestData.rect,
            buttonRectRelative: tempButtonData 
        };
        
        setPhantomBridges(prev => [...prev, newBridge]);
        
        // Reset
        setQuery("");
        setCreationStep('idle');
        setTempSourceData(null);
        setTempDestData(null);
        setTempButtonData(null);
        setAiResponse("Bridge Created! Click the button to run.");
        return;
    }

    if (!selectionBox) { setAiResponse("Please draw a box first."); return; }
    
    const scale = window.devicePixelRatio || 1;
    
    try {
        // --- LOGIC FOR STEPS 1 & 2 (Using window under cursor) ---
        if (creationStep !== 'drawing_button') {
            const winFullData = await invoke<{ hwnd: number, x: number, y: number }>("get_window_under_cursor", { 
                 x: Math.round(selectionBox.x * scale), 
                 y: Math.round(selectionBox.y * scale) 
            });
            
            const winLogicalX = winFullData.x / scale;
            const winLogicalY = winFullData.y / scale;
            
            const relativeRect = {
                x: selectionBox.x - winLogicalX,
                y: selectionBox.y - winLogicalY,
                w: selectionBox.w,
                h: selectionBox.h
            };

            if (creationStep === 'drawing_source' || creationStep === 'idle') {
                setTempSourceData({ hwnd: winFullData.hwnd, rect: relativeRect });
                setCreationStep('drawing_dest');
                setSelectionBox(null);
                setAiResponse("Step 2: Draw box over the DESTINATION FORM fields.");
                
            } else if (creationStep === 'drawing_dest') {
                setTempDestData({ hwnd: winFullData.hwnd, rect: relativeRect });
                setCreationStep('drawing_button');
                setSelectionBox(null);
                setAiResponse("Step 3: Draw where you want the START BUTTON to appear.");
            }
        } 
        // LOGIC FOR STEP 3 (Using saved Destination Window) ---
        else if (creationStep === 'drawing_button') {
            if (!tempDestData) return;

            // 1. Get the position of the DESTINATION window (from Step 2)
            // We ignore what's under the cursor and anchor strictly to the form app.
            const destWinPos = await invoke<{ x: number, y: number }>("get_window_pos", { hwnd: tempDestData.hwnd });
            
            const destLogicalX = destWinPos.x / scale;
            const destLogicalY = destWinPos.y / scale;

            // 2. Calculate offset relative to THAT window
            const buttonRelativeRect = {
                x: selectionBox.x - destLogicalX,
                y: selectionBox.y - destLogicalY,
                w: selectionBox.w,
                h: selectionBox.h
            };

            setTempButtonData(buttonRelativeRect);
            setCreationStep('naming');
            setSelectionBox(null);
            setAiResponse("Step 4: Name this bridge & Press Enter");
            setTimeout(() => mainInputRef.current?.focus(), 50);
        }

    } catch (e) {
        setAiResponse("Failed to anchor: " + e);
    }
    return;
}
    if (mode === 'rewind') {
        setIsProcessing(true); 
        try {
            const answer = await invoke<string>("ask_rewind", { userPrompt: query });
            setAiResponse(answer);
        } catch (e) {
            setAiResponse("Rewind Error: " + e);
        } finally {
            setIsProcessing(false);
        }
        return; 
    }

    setIsProcessing(true);
    setAiResponse(null);

    try {
      const x = selectionBox ? selectionBox.x : 0;
      const y = selectionBox ? selectionBox.y : 0;
      const w = selectionBox ? selectionBox.w : 0;
      const h = selectionBox ? selectionBox.h : 0;

      // Manual Camera Click Logic
      if (mode === 'visual' && !lastScreenshot) {
          // 1. Hide Window
          await appWindow.hide(); 
          // 2. Wait for hide
          await new Promise(r => setTimeout(r, 250)); 

          const frame = await invoke<string>("capture_screen", { x, y, w, h });
          
          setLastScreenshot(frame);
          setAiResponse("Captured. Crop (optional) then send.");
          
          // 3. Show Window
          await appWindow.show(); 
          await appWindow.setFocus();
          
          setIsProcessing(false); 
          return; 
      }

      let base64Image = "";

      if (mode === 'visual' && lastScreenshot) {
          if (visualCrop) {
              console.log("✂️ Cropping Existing Image...");
              base64Image = await getCroppedImage(lastScreenshot, visualCrop);
          } else {
              console.log("🖼️ Using Full Frame...");
              base64Image = lastScreenshot;
          }
      } else {
          base64Image = await invoke<string>("capture_screen", { x, y, w, h });
          if (mode !== 'ghost') setLastScreenshot(base64Image); 
      }
      
      let finalPrompt = query;
      let systemInstruction = "";

      if (mode === 'ghost') {
        systemInstruction = "You are a Ghost Typist. Output ONLY the raw code or text requested. No markdown, no explanations, no preamble. Do not use code blocks.";
        finalPrompt = `${systemInstruction} \n\n User Request: ${query}`;
      } else if (mode === 'mimic') {
        systemInstruction = 
          "You are an Intelligent Automation Engine (RPA). " +
          "1. ANALYZE the screen to detect the LOGIC connecting the source data to the destination data. " +
          "2. APPLY that logic to the next unprocessed item on the screen. " +
          "3. OUTPUT the result as a keystroke sequence. " +
          "4. USE '[[TAB]]' to move between fields/columns. " +
          "5. USE '[[ENTER]]' to move to the next row/item. " +
          "6. IMPORTANT: Do not just copy text. TRANSFORM it based on the pattern you see.";
        
        finalPrompt = `${systemInstruction} \n\n User Context: ${query || mimicContext || "Apply the logic I am using to the next item."}`;
      } else if (mode === 'reality') {
        setIsWatching(true);
        setHasTriggered(false); // Reset on start
        setAiResponse("Connecting to Gemini 3.0 Live...");
        
        await invoke("exit_overlay_mode"); 

        await invoke("start_reality_hook", { 
            x, y, w, h, 
            prompt: query || "Alert if anything changes" 
        });
        
        setAiResponse("👁️ MONITORING ACTIVE (Smart Gatekeeper Mode)");
        setIsProcessing(false);
        setSelectionBox(null);
        return; 
      } 
      else {
        systemInstruction = "You are a helpful AI assistant. Look at the screenshot provided. Answer the user's question naturally and concisely. Do NOT output JSON or coordinates unless explicitly asked.";
        finalPrompt = `${systemInstruction} \n\n User Question: ${query || "What is on my screen?"}`;
      }

      const answer = await invoke<string>("ask_gemini", { images: [base64Image], userPrompt: finalPrompt });

      if (mode === 'ghost' || mode === 'mimic') {
        setAiResponse(mode === 'ghost' ? "Ghost Pilot Active..." : "Mimic Engine Active...");
        await invoke("ghost_type", { text: answer });
        setAiResponse("Task Complete.");
      } else {
        setAiResponse(answer);
      }

    } catch (error) { setAiResponse("Error: " + error); } 
    finally { setIsProcessing(false); }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (ignoreInputRef.current) {
        e.preventDefault();
        return;
    }

    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) { 
        e.preventDefault(); 
        handleAction(); 
    }
  };

  return (
    <div 
        className={clsx(
            "h-screen w-screen overflow-hidden flex flex-col text-white font-sans antialiased relative transition-colors duration-700",
            hasTriggered ? "bg-emerald-950" : (mode === 'reality' || mode === 'phantom') 
                ? "bg-transparent cursor-crosshair" 
                : "glass-panel selection:bg-purple-500/30 selection:text-purple-200",
            // DISABLE POINTER EVENTS ON MAIN WRAPPER IF PASSTHROUGH IS ON
            isPassthrough && "pointer-events-none" 
        )}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
    >
        {/* CLICK-THROUGH BANNER */}
        {isPassthrough && (
            <div className="absolute top-0 inset-x-0 h-12 bg-red-500/20 border-b border-red-500/50 flex items-center justify-center z-[100] backdrop-blur-md pointer-events-auto">
                <button 
                    onClick={() => setIsPassthrough(false)}
                    className="text-red-200 font-bold tracking-widest flex items-center gap-2 hover:bg-red-500/20 px-4 py-1 rounded cursor-pointer transition-colors"
                >
                    <Unlock className="w-4 h-4" /> 
                    INTERACTION LOCKED. CLICK TO RESTORE (OR ALT+T)
                </button>
            </div>
        )}
        
        {mode === 'ghost' && showGhostOverlay && (
            <div className="absolute inset-0 flex flex-col justify-end pb-8 px-4 items-center bg-black/40 backdrop-blur-sm animate-in fade-in duration-200 z-50 pointer-events-none">
                <div className="w-full max-w-xl bg-black/80 backdrop-blur-xl border border-purple-500/30 rounded-2xl p-4 shadow-2xl flex items-center gap-4 pointer-events-auto">
                    <div className="p-2 bg-purple-500/20 rounded-lg animate-pulse h-fit">
                        <Ghost className="w-5 h-5 text-purple-400" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <p className="text-[10px] text-purple-400 font-bold tracking-widest uppercase mb-1">GHOST PILOT ACTIVE</p>
                        <p 
                            ref={ghostTextRef}
                            className="text-lg font-medium text-white font-mono break-words whitespace-pre-wrap leading-tight max-h-32 overflow-y-auto pr-2 custom-scrollbar"
                        >
                            {ghostText || <span className="text-gray-500 italic">Listening for input...</span>}
                        </p>
                    </div>
                    <div className="flex flex-col items-end gap-1 h-fit">
                        <span className="text-[9px] text-gray-500 bg-white/5 px-2 py-0.5 rounded">ENTER to send</span>
                        <span className="text-[9px] text-gray-500 bg-white/5 px-2 py-0.5 rounded">ESC to cancel</span>
                    </div>
                </div>
            </div>
        )}

        <aside 
            className={clsx(
                "absolute top-12 bottom-0 left-0 w-80 bg-black/90 backdrop-blur-2xl border-r border-white/5 z-30 shadow-2xl flex flex-col transform-gpu will-change-transform",
                "transition-transform duration-500 ease-[cubic-bezier(0.32,0.72,0,1)]", 
                (mode === 'ghost' && isDrawerOpen) ? "translate-x-0" : "-translate-x-full"
            )}
            onMouseDown={(e) => e.stopPropagation()} 
        >
            <div className="p-4 border-b border-white/5 flex justify-between items-center bg-white/5">
                <div className="flex items-center gap-2 text-purple-300 font-bold uppercase tracking-wider text-[10px]">
                    <FileText className="w-3 h-3" /> Neural Link
                </div>
                <button onClick={() => setIsDrawerOpen(false)} className="p-1.5 hover:bg-white/10 rounded-md transition-colors"><ChevronLeft className="w-4 h-4 text-gray-400" /></button>
            </div>
            
            <div className="p-4 flex-1 overflow-y-auto space-y-5">
                {brainItems.length > 0 && (
                    <div className="space-y-2">
                        <label className="text-[10px] text-gray-500 font-bold uppercase tracking-widest">Active Memories</label>
                        <div className="flex flex-col gap-2 max-h-40 overflow-y-auto pr-1 custom-scrollbar">
                            {brainItems.map((item, idx) => (
                                <div key={idx} className="flex flex-col gap-2 p-2 bg-white/5 rounded-md border border-white/5 text-xs text-gray-300 hover:bg-white/10 group transition-colors">
                                    {editingIndex === idx ? (
                                        <div className="flex flex-col gap-2 w-full">
                                            <textarea 
                                                value={editText} 
                                                onChange={(e) => setEditText(e.target.value)} 
                                                className="w-full bg-black/50 p-2 rounded text-xs text-white focus:outline-none focus:ring-1 focus:ring-purple-500"
                                                rows={3}
                                            />
                                            <div className="flex gap-2 justify-end">
                                                <button onClick={() => setEditingIndex(null)} className="text-[10px] text-gray-400 hover:text-white">Cancel</button>
                                                <button onClick={() => saveEdit(idx)} className="text-[10px] text-purple-300 hover:text-purple-100 flex items-center gap-1"><Check className="w-3 h-3" /> Save</button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="flex justify-between items-start w-full">
                                            <p className="line-clamp-2 w-full pr-2 text-[11px] leading-tight">{item}</p>
                                            <div className="flex flex-col gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                                <button onClick={() => startEditing(idx, item)} className="p-1 text-gray-500 hover:text-blue-400"><Edit2 className="w-3 h-3" /></button>
                                                <button onClick={() => handleDeleteItem(idx)} className="p-1 text-gray-500 hover:text-red-400"><X className="w-3 h-3" /></button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                <div className="space-y-2">
                    <label className="text-[10px] text-gray-500 font-bold uppercase tracking-widest">Add Knowledge</label>
                    <textarea 
                        value={brainText}
                        onChange={(e) => setBrainText(e.target.value)}
                        placeholder="Paste context here..."
                        spellCheck={false}
                        className="w-full h-24 bg-black/40 border border-white/10 rounded-lg p-3 text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:border-purple-500/50 focus:ring-1 focus:ring-purple-500/20 resize-none transition-all"
                    />
                    <button 
                        onClick={handleManualFeed}
                        disabled={!brainText}
                        className="w-full py-2 bg-white/5 hover:bg-purple-500/20 text-purple-200 text-xs font-medium rounded-lg border border-white/5 hover:border-purple-500/30 flex items-center justify-center gap-2 transition-all active:scale-[0.98]"
                    >
                        <Save className="w-3 h-3" /> Save to Brain
                    </button>
                </div>

                <div className="space-y-2">
                    <button 
                        onClick={triggerFileUpload}
                        className="w-full py-4 border border-dashed border-white/10 rounded-lg hover:border-purple-500/30 hover:bg-purple-500/5 transition-all group flex flex-col items-center gap-2 active:scale-[0.98]"
                    >
                        <div className="flex items-center gap-2">
                            <Upload className="w-4 h-4 text-gray-500 group-hover:text-purple-400 transition-colors" />
                            <span className="text-[10px] text-gray-500 group-hover:text-purple-300 transition-colors">Upload File</span>
                        </div>
                    </button>
                    <input type="file" ref={fileInputRef} onChange={handleFileUpload} className="hidden" />
                </div>

                <div className="pt-2 border-t border-white/5">
                    <button onClick={handleClearBrain} className="w-full py-2 text-red-400/70 hover:text-red-400 text-xs flex items-center justify-center gap-2 transition-colors hover:bg-red-500/10 rounded-lg active:scale-[0.98]">
                        <Trash2 className="w-3 h-3" /> Wipe All
                    </button>
                </div>
            </div>
        </aside>

        {mode === 'ghost' && !isDrawerOpen && (
            <button 
                onClick={() => setIsDrawerOpen(true)}
                className="absolute left-0 top-1/2 -translate-y-1/2 z-30 py-3 pl-1 pr-2 bg-black/40 backdrop-blur-md border-y border-r border-white/10 rounded-r-xl text-purple-300 hover:bg-purple-500/20 hover:pl-2 transition-all duration-300 group shadow-lg"
            >
                <ChevronRight className="w-4 h-4 group-hover:scale-110 transition-transform" />
            </button>
        )}

        {/* PHANTOM BUTTONS RENDERING */}
        {/* If passthrough is ON, buttons are faded and unclickable to let you click through */}
        {/* If passthrough is OFF, buttons are fully opaque and clickable */}

{phantomBridges.map(bridge => {
    // If bounds aren't ready, don't render yet (prevents "ghost" jumps)
    const bounds = bridgeBounds[bridge.id];
    if (!bounds) return null; 
    
    return (
    <div 
        key={bridge.id} 
        className={clsx(
            "absolute z-40 group cursor-pointer flex items-center justify-center transform transition-transform active:scale-95 duration-100", 
            isPassthrough ? "opacity-50 pointer-events-none" : "pointer-events-auto"
        )} 
        style={{ 
            left: bounds.x, 
            top: bounds.y, 
            width: bounds.w, 
            height: bounds.h 
        }} 
        onClick={() => handleBridgeClick(bridge)}
    >
        <div className="absolute inset-0 bg-indigo-500/10 backdrop-blur-md border border-indigo-400/30 rounded-xl group-hover:bg-indigo-500/20 transition-all shadow-[0_8px_32px_rgba(0,0,0,0.2)]" />
        <span className="relative z-10 text-[10px] font-bold tracking-wide font-mono text-indigo-100 px-2 text-center truncate">{bridge.label}</span>
        
        {!isPassthrough && (
            <div className="absolute -top-2 -right-2 hidden group-hover:flex gap-1 scale-0 group-hover:scale-100 transition-transform duration-200 pointer-events-auto">
                <button onClick={(e) => handleDeletePhantom(bridge.id, e)} className="p-1.5 bg-red-500 text-white rounded-full shadow-lg hover:bg-red-600"><X className="w-2 h-2" /></button>
            </div>
        )}
    </div>
    );
})}

            {selectionBox && (
        <div 
            className={clsx("absolute border-2 z-10 pointer-events-none rounded-lg", 
                mode === 'phantom' ? "border-indigo-400 bg-indigo-400/5" : "border-emerald-400 bg-emerald-400/5"
            )}
            style={{ left: selectionBox.x, top: selectionBox.y, width: selectionBox.w, height: selectionBox.h }}
        >
            <div 
                className={clsx(
                    "absolute -top-8 left-0 text-white text-[10px] font-bold px-3 py-1 rounded-full shadow-lg tracking-wider flex items-center gap-2 cursor-pointer pointer-events-auto hover:scale-105 active:scale-95 transition-transform", 
                    mode === 'phantom' ? "bg-indigo-500 hover:bg-indigo-400" : "bg-emerald-500 hover:bg-emerald-400"
                )}
                // Stop "Draw New Box" logic from firing when you press down
                onMouseDown={(e) => e.stopPropagation()} 
                onClick={(e) => {
                    e.stopPropagation(); 
                    handleAction();      
                }}
            >
                {mode === 'phantom' ? (
    creationStep === 'drawing_source' ? "STEP 1: CONFIRM SOURCE" : 
    creationStep === 'drawing_dest' ? "STEP 2: CONFIRM DEST" :
    "STEP 3: CONFIRM BUTTON"
) : "CONFIRM WATCH AREA"}
                <ChevronRight className="w-3 h-3" />
            </div>
        </div>
    )}

        <div 
            data-tauri-drag-region 
            className="h-12 border-b border-white/5 flex items-center px-4 justify-between bg-black/60 backdrop-blur-xl cursor-grab active:cursor-grabbing shrink-0 z-50 shadow-sm"
            // REMOVED e.stopPropagation() TO ENABLE DRAGGING
        >
          <div className="flex gap-2 pointer-events-none">
            <div className={clsx("flex items-center gap-2 text-[10px] font-bold tracking-widest px-3 py-1.5 rounded-full transition-colors border", 
                hasTriggered ? "text-emerald-300 bg-emerald-500/20 border-emerald-500" :
                mode === 'ghost' ? "text-purple-300 bg-purple-500/10 border-purple-500/20" : 
                mode === 'mimic' ? "text-amber-300 bg-amber-500/10 border-amber-500/20" : 
                mode === 'phantom' ? "text-indigo-300 bg-indigo-500/10 border-indigo-500/20" :
                mode === 'rewind' ? "text-orange-300 bg-orange-500/10 border-orange-500/20" :
                "text-emerald-300 bg-emerald-500/10 border-emerald-500/20"
            )}>
              <span className={clsx("w-1.5 h-1.5 rounded-full shadow-[0_0_8px_currentColor]", 
                hasTriggered ? "bg-emerald-400 animate-pulse" :
                isWatching ? "bg-emerald-400 text-emerald-400 animate-pulse" : 
                mode === 'ghost' ? "bg-purple-400 text-purple-400 animate-pulse" : 
                mode === 'mimic' ? "bg-amber-400 text-amber-400 animate-pulse" : 
                mode === 'phantom' ? "bg-indigo-400 text-indigo-400 animate-pulse" :
                mode === 'rewind' ? "bg-orange-400 text-orange-400 animate-pulse" :
                "bg-emerald-400 text-emerald-400 animate-pulse"
              )} />
              {hasTriggered ? "GOAL REACHED" : isWatching ? "LIVE MONITOR..." : mode.toUpperCase()}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/* NEW MANUAL TOGGLE BUTTON FOR CLICK-THROUGH */}
            {mode === 'phantom' && (
                <button 
                    onClick={() => setIsPassthrough(!isPassthrough)}
                    className={clsx("p-1.5 rounded-lg transition-colors border", isPassthrough ? "bg-red-500/20 border-red-500 text-red-300" : "bg-white/5 border-white/10 text-gray-400 hover:text-white")}
                    title="Toggle Click-Through (Alt+T)"
                >
                    {isPassthrough ? <Lock className="w-4 h-4" /> : <MousePointerClick className="w-4 h-4" />}
                </button>
            )}

            <button onClick={() => appWindow.minimize()} className="p-2 hover:bg-white/5 rounded-lg transition-colors text-gray-500 hover:text-white active:scale-90 duration-200"><Minus className="w-4 h-4" /></button>
            <button onClick={() => appWindow.close()} className="p-2 hover:bg-red-500/10 rounded-lg transition-colors text-gray-500 hover:text-red-400 active:scale-90 duration-200"><X className="w-4 h-4" /></button>
          </div>
        </div>

        <div 
            className={clsx(
                "flex-1 p-6 flex flex-col items-center justify-center overflow-y-auto z-20 pointer-events-none",
                // HIDE BACKGROUND GRADIENT IF IN PHANTOM MODE WITH BUTTONS (SO USER CAN SEE APP BEHIND)
                (mode === 'phantom' && phantomBridges.length > 0) ? "bg-transparent" : "bg-gradient-to-b from-black/20 to-black/80"
            )}
        >
            <div className="pointer-events-auto w-full flex flex-col items-center max-w-2xl my-auto">
                {isProcessing ? (
                <div className="flex flex-col items-center gap-4 animate-in fade-in zoom-in duration-300">
                    <div className="relative">
                        <div className={clsx("absolute inset-0 blur-lg opacity-20 animate-pulse", mode === 'ghost' ? "bg-purple-500" : "bg-blue-500")} />
                        <Loader2 className={clsx("w-10 h-10 animate-spin relative z-10", mode === 'ghost' ? "text-purple-400" : mode === 'mimic' ? "text-amber-400" : "text-blue-400")} />
                    </div>
                    <span className="text-xs text-gray-400 font-mono tracking-widest animate-pulse">PROCESSING...</span>
                </div>
                ) : isWatching ? (
                    <div className="flex flex-col items-center gap-8 animate-in slide-in-from-bottom-4 duration-500">
                      
                      {hasTriggered ? (
                        <div className="flex flex-col items-center gap-6">
                            <div className="p-6 bg-emerald-500 rounded-full border-4 border-emerald-400 shadow-[0_0_40px_rgba(16,185,129,0.3)] animate-in zoom-in duration-300">
                                <CheckCircle2 className="w-16 h-16 text-white" />
                            </div>
                            <div className="text-center space-y-2">
                                <h1 className="text-3xl font-black text-white tracking-tighter uppercase italic">Match Confirmed</h1>
                                <p className="text-emerald-200 font-medium bg-emerald-500/20 px-4 py-1 rounded-full border border-emerald-500/30">
                                    "{query || "Condition met"}"
                                </p>
                            </div>
                            <button 
                                onClick={() => setHasTriggered(false)} 
                                className="px-10 py-4 bg-emerald-500 text-white rounded-2xl font-black text-lg shadow-xl hover:bg-emerald-400 transition-all hover:scale-105 active:scale-95"
                            >
                                CONTINUE
                            </button>
                        </div>
                      ) : (
                        <>
                          <div className="p-4 bg-emerald-500/10 rounded-full border border-emerald-500/20 shadow-[0_0_30px_rgba(16,185,129,0.1)]">
                            <BellRing className="w-12 h-12 text-emerald-400 animate-pulse" />
                          </div>
                          <div className="text-center space-y-1">
                            <p className="text-emerald-300 font-bold tracking-wide uppercase tracking-widest text-sm">Watching Target State</p>
                            <span className="text-[10px] text-emerald-500/60 uppercase tracking-widest italic">"{query}"</span>
                          </div>
                        </>
                      )}
                      
                      {!hasTriggered && (
                        <button onClick={stopWatching} className="px-6 py-2 bg-red-500/10 text-red-400 rounded-full border border-red-500/20 hover:bg-red-500/20 hover:border-red-500/40 transition-all text-xs font-bold tracking-wider active:scale-95">STOP MONITORING</button>
                      )}
                    </div>
                ) : lastScreenshot && mode !== 'phantom' && mode !== 'rewind' ? (
                <div className="w-full flex flex-col gap-4 animate-in fade-in zoom-in duration-500 slide-in-from-bottom-2 max-h-full">
                    <div 
                        className="shrink-0 flex justify-center bg-black/50 rounded-xl border border-white/10 overflow-hidden shadow-2xl relative cursor-crosshair group"
                        onMouseDown={(e) => { e.stopPropagation(); handleVisualMouseDown(e); }}
                        onMouseMove={handleVisualMouseMove}
                        onMouseUp={handleVisualMouseUp}
                        onMouseLeave={handleVisualMouseUp}
                    >
                        <img 
                            ref={visualImageRef}
                            src={lastScreenshot} 
                            className="w-auto h-auto max-w-full max-h-[40vh] object-contain select-none pointer-events-none" 
                        />
                        {visualCrop && (
                            <div className="absolute border-2 border-yellow-400 bg-yellow-400/10 z-10" style={{ left: visualCrop.x, top: visualCrop.y, width: visualCrop.w, height: visualCrop.h }}>
                                <div className="absolute -top-6 left-0 bg-yellow-500 text-black text-[9px] font-bold px-2 py-0.5 rounded-full shadow-lg tracking-wider flex items-center gap-1">
                                    <Crop className="w-2 h-2" /> FOCUS
                                </div>
                            </div>
                        )}
                        <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity bg-black/60 backdrop-blur-md px-2 py-1 rounded-md text-[9px] text-gray-300 font-medium pointer-events-none">
                            Draw box to crop
                        </div>
                    </div>
                    
                    <div className={clsx(
                        "p-5 rounded-xl border backdrop-blur-xl transition-colors shadow-lg", 
                        "bg-white/5 border-white/10"
                    )}>
                        <div className="flex gap-2 mb-3">
                            <button onClick={() => { setLastScreenshot(null); setVisualCrop(null); }} className="text-[10px] text-gray-300 hover:text-white flex items-center gap-1 bg-white/10 px-2 py-1 rounded border border-white/10 transition-colors">
                                <RefreshCw className="w-3 h-3" /> Retake
                            </button>
                            {visualCrop && (
                                <button onClick={() => setVisualCrop(null)} className="text-[10px] text-yellow-300 hover:text-yellow-200 flex items-center gap-1 bg-yellow-500/10 px-2 py-1 rounded border border-yellow-500/20 transition-colors">
                                <X className="w-3 h-3" /> Clear Crop (Using Full Screen)
                                </button>
                            )}
                        </div>
                        <p className="text-sm text-gray-200 leading-relaxed whitespace-pre-wrap font-medium">
                            <span className="text-xs font-bold text-blue-400 uppercase tracking-wider block mb-2">Analysis Result</span> 
                            {aiResponse || "Ready."}
                        </p>
                    </div>
                </div>
                ) : (
        (mode === 'phantom' && (phantomBridges.length > 0 || isDrawing)) ? null : (
        <div className="text-center space-y-6 opacity-80 animate-in fade-in duration-700">
            <div className={clsx("w-24 h-24 mx-auto rounded-3xl flex items-center justify-center bg-gradient-to-b border border-white/5 shadow-2xl transition-all duration-300",
                mode === 'ghost' ? "from-purple-500/20 to-purple-900/5 border-purple-500/20" : 
                mode === 'mimic' ? "from-amber-500/20 to-amber-900/5 border-amber-500/20" :
                mode === 'reality' ? "from-emerald-500/20 to-emerald-900/5 border-emerald-500/20" :
                mode === 'phantom' ? "from-indigo-500/20 to-indigo-900/5 border-indigo-500/20" :
                mode === 'rewind' ? "from-orange-500/20 to-orange-900/5 border-orange-500/20" :
                "from-blue-500/20 to-blue-900/5 border-blue-500/20 cursor-pointer hover:scale-105 active:scale-95"
            )}
            onClick={() => mode === 'visual' && handleAction()}
            >
                {mode === 'ghost' ? <Ghost className="w-10 h-10 text-purple-200 drop-shadow-[0_0_15px_rgba(168,85,247,0.5)]" /> : 
                 mode === 'mimic' ? (
                     isMimicRecording ? <Disc className="w-10 h-10 text-red-400 animate-pulse drop-shadow-[0_0_15px_rgba(248,113,113,0.5)]" /> :
                     isMimicRunning ? <Play className="w-10 h-10 text-green-400 animate-pulse drop-shadow-[0_0_15px_rgba(74,222,128,0.5)]" /> :
                     <Layers className="w-10 h-10 text-amber-200 drop-shadow-[0_0_15px_rgba(251,191,36,0.5)]" />
                 ) :
                 mode === 'reality' ? <Database className="w-10 h-10 text-emerald-200 drop-shadow-[0_0_15px_rgba(52,211,153,0.5)]" /> :
                 mode === 'phantom' ? <Eye className="w-10 h-10 text-indigo-200 drop-shadow-[0_0_15px_rgba(99,102,241,0.5)]" /> :
                 mode === 'rewind' ? <Clock className="w-10 h-10 text-orange-200 drop-shadow-[0_0_15px_rgba(251,146,60,0.5)]" /> :
                 <Camera className="w-10 h-10 text-blue-200 drop-shadow-[0_0_15px_rgba(96,165,250,0.5)]" />
                }
            </div>
            
            <div className="space-y-2">
                <h2 className="text-lg font-medium text-white tracking-tight">
                    {mode === 'ghost' ? "Ghost Pilot Active" : 
                     mode === 'mimic' ? "Mimic Engine Ready" : 
                     mode === 'reality' ? "Reality Hooks" :
                     mode === 'phantom' ? "Universal Bridge" :
                     mode === 'rewind' ? "Temporal Rewind" :
                     "Visual Intelligence"}
                </h2>
                <p className="text-sm text-gray-400 font-light max-w-xs mx-auto leading-relaxed">
    {mode === 'ghost' 
        ? (aiResponse || "ALT+Shift+S to activate. Open the Neural Link to feed context.") 
        : mode === 'mimic' ? (aiResponse || "Alt+R: Learn | Alt+P: Run Batch Automation") 
        : mode === 'reality' ? "Draw a region to monitor. I'll alert you when it changes." 
        : mode === 'phantom' ? (
            creationStep === 'drawing_source' ? "Step 1: Draw box over Source Data" :
            creationStep === 'drawing_dest' ? "Step 2: Draw box over Destination Form" :
            creationStep === 'drawing_button' ? "Step 3: Draw the Start Button" :
            creationStep === 'naming' ? "Step 4: Name it & Press Enter" :
            "Draw a box to connect apps."
        )
        : mode === 'rewind' ? "Record your screen history to search it later." 
        : mode === 'visual' ? "Capture your screen to do whatever you want like rephrase, translate, explain or ask about." 
        : "Capture your screen to analyze content or extract data."}
</p>
            </div>

            {mode === 'rewind' && (
                <div className="flex flex-col items-center gap-3">
                    <button onClick={() => setIsRewindActive(!isRewindActive)} className={clsx("flex items-center gap-3 px-6 py-3 rounded-full font-bold text-xs tracking-widest transition-all shadow-lg active:scale-95 border", isRewindActive ? "bg-red-500/10 text-red-400 border-red-500/30 hover:bg-red-500/20" : "bg-white/5 text-gray-300 border-white/10 hover:bg-white/10 hover:border-white/20")}>
                        <div className={clsx("w-2 h-2 rounded-full", isRewindActive ? "bg-red-500 animate-pulse" : "bg-gray-500")} />
                        {isRewindActive ? "STOP RECORDING" : "START RECORDING"}
                    </button>
                    {isRewindActive && <span className="text-[9px] text-orange-400/80 font-mono tracking-wider">BUFFERING: 1 FRAME / SEC</span>}
                    {aiResponse && <div className="text-xs text-orange-200 mt-2 p-3 bg-orange-950/30 border border-orange-500/20 rounded-lg max-w-sm">{aiResponse}</div>}
                </div>
            )}
        </div>
        )
                )}
            </div>
        </div>

        <div 
            className="p-4 bg-black/80 backdrop-blur-xl border-t border-white/5 shrink-0 z-20 pb-6"
            onMouseDown={(e) => e.stopPropagation()} 
        >
           <div className="relative group max-w-3xl mx-auto">
             <input 
               ref={mainInputRef} 
               type="text" 
               value={query} 
               onChange={(e) => setQuery(e.target.value)} 
               onKeyDown={handleKeyDown}
               spellCheck={false}
               autoComplete="off"
               placeholder={creationStep === 'naming' ? "Name this action (e.g. 'Move Patient Name')..." : mode === 'phantom' ? "Draw box to start..." :mode === 'rewind' ? "Search memory (e.g. 'What flight number?')" : mode === 'ghost' ? "Instruction (e.g. 'Write a react component')" : mode === 'reality' ? "Trigger Condition (e.g. 'Value > 100')" : "Ask anything..."}
               className="w-full bg-white/5 border border-white/10 rounded-2xl py-4 pl-12 pr-14 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-white/20 focus:ring-1 focus:ring-white/10 transition-all shadow-inner font-medium"
             />
             <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-600 group-focus-within:text-white transition-colors" />
             <button onClick={handleAction} className="absolute right-2 top-1/2 -translate-y-1/2 p-2 hover:bg-white/10 rounded-xl transition-all text-gray-400 hover:text-white active:scale-90">
                {isWatching ? <X className="w-5 h-5 text-red-400" /> : 
                 (mode === 'visual' && !lastScreenshot) ? <Camera className="w-5 h-5" /> :
                 <Send className="w-5 h-5" />
                }
             </button>
           </div>
        </div>

        <div 
            className="grid grid-cols-6 border-t border-white/5 divide-x divide-white/5 bg-black/90 backdrop-blur-2xl shrink-0 z-20"
            onMouseDown={(e) => e.stopPropagation()} 
        >
           <FeatureButton icon={Zap} label="Visual" active={mode === 'visual'} onClick={() => handleModeSwitch('visual')} color="emerald" />
           <FeatureButton icon={Ghost} label="Ghost" active={mode === 'ghost'} onClick={() => handleModeSwitch('ghost')} color="purple" />
           <FeatureButton icon={Layers} label="Mimic" active={mode === 'mimic'} onClick={() => handleModeSwitch('mimic')} color="amber" />
           <FeatureButton icon={Database} label="Reality" active={mode === 'reality'} onClick={() => handleModeSwitch('reality')} color="emerald" />
           <FeatureButton icon={Eye} label="Phantom" active={mode === 'phantom'} onClick={() => handleModeSwitch('phantom')} color="indigo" />
           <FeatureButton icon={Clock} label="Rewind" active={mode === 'rewind'} onClick={() => handleModeSwitch('rewind')} color="orange" />
        </div>
    </div>
  );
}

function FeatureButton({ icon: Icon, label, active, onClick, color = "blue" }: { icon: any, label: string, active?: boolean, onClick?: () => void, color?: string }) {
  const activeClass = active 
    ? (color === "purple" ? "text-purple-300 bg-purple-500/20 shadow-[inset_0_0_15px_rgba(168,85,247,0.2)]" : 
       color === "amber" ? "text-amber-300 bg-amber-500/20 shadow-[inset_0_0_15px_rgba(251,191,36,0.2)]" : 
       color === "emerald" ? "text-emerald-300 bg-emerald-500/20 shadow-[inset_0_0_15px_rgba(52,211,153,0.2)]" : 
       color === "indigo" ? "text-indigo-300 bg-indigo-500/20 shadow-[inset_0_0_15px_rgba(99,102,241,0.2)]" : 
       color === "orange" ? "text-orange-300 bg-orange-500/20 shadow-[inset_0_0_15px_rgba(251,146,60,0.2)]" : 
       "text-blue-300 bg-blue-500/20")
    : "text-gray-500 hover:text-gray-300 hover:bg-white/5";

  return (
    <button onClick={onClick} className={clsx("flex flex-col items-center justify-center py-4 gap-2 transition-all duration-300 group active:scale-95 relative overflow-hidden", active && "z-10")}>
      {active && <div className={clsx("absolute inset-x-0 top-0 h-[1px] shadow-[0_0_10px_2px_currentColor] opacity-50", 
        color === "purple" ? "text-purple-500 bg-purple-500" : 
        color === "amber" ? "text-amber-500 bg-amber-500" : 
        color === "emerald" ? "text-emerald-500 bg-emerald-500" : 
        color === "indigo" ? "text-indigo-500 bg-indigo-500" : 
        color === "orange" ? "text-orange-500 bg-orange-500" : "text-blue-500 bg-blue-500"
      )} />}
      <Icon className={clsx("w-5 h-5 transition-transform duration-300 group-hover:scale-110", activeClass)} />
      <span className={clsx("text-[9px] font-bold uppercase tracking-widest transition-colors duration-300", active ? "text-white" : "text-gray-600 group-hover:text-gray-400")}>{label}</span>
    </button>
  );
}

export default App;