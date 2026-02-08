use screenshots::Screen;
use std::io::Cursor;
use base64::{Engine as _, engine::general_purpose};
use image::{ImageOutputFormat, GenericImageView, DynamicImage};
use serde::Deserialize;
use serde_json::json;
use enigo::{Enigo, Keyboard, Mouse, Settings, Direction, Coordinate, Key as EnigoKey};
use std::sync::{Arc, Mutex};
use tauri::{State, Manager, Emitter, AppHandle};
use std::collections::VecDeque;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState, Code, Modifiers};
use rdev::{listen, EventType, Key as RdevKey};
use std::fs;
use std::path::PathBuf;
use std::time::{Instant, Duration};
use arboard::Clipboard;

// --- WinAPI Dependencies ---
// Added Z-Order traversal imports (GetTopWindow, GetWindow, etc.)
use winapi::um::winuser::{
    GetWindowRect, GetAncestor, GA_ROOT, 
    GetWindowThreadProcessId, IsWindowVisible,
    GetTopWindow, GetWindow, GW_HWNDNEXT
};
use winapi::um::processthreadsapi::GetCurrentProcessId;
use winapi::shared::windef::{HWND, RECT};

// --- Knowledge Base State ---
struct KnowledgeBase {
    data: Mutex<Vec<String>>,
    file_path: PathBuf,
}

impl KnowledgeBase {
    fn new(path: PathBuf) -> Self {
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let data = if let Ok(content) = fs::read_to_string(&path) {
            serde_json::from_str(&content).unwrap_or_default()
        } else {
            Vec::new()
        };
        Self { data: Mutex::new(data), file_path: path }
    }

    fn save(&self) {
        let data = self.data.lock().unwrap();
        let json = serde_json::to_string_pretty(&*data).unwrap_or_default();
        let _ = fs::write(&self.file_path, json);
    }
}

// --- Rewind State ---
struct RewindState {
    frames: Mutex<VecDeque<String>>,
}

// --- Ghost Listening State ---
struct GhostState {
    is_listening: Mutex<bool>,
    buffer: Mutex<String>,
    last_toggle: Mutex<Instant>,
}

// --- Reality Hook State ---
struct RealityState {
    session_id: Arc<Mutex<u32>>, 
}

// --- Overlay State ---
struct OverlayState {
    original_bounds: Mutex<Option<(i32, i32, u32, u32)>>, 
}

#[derive(Deserialize)]
struct GeminiResponse {
    candidates: Option<Vec<Candidate>>,
}
#[derive(Deserialize)]
struct Candidate {
    content: Content,
}
#[derive(Deserialize)]
struct Content {
    parts: Vec<Part>,
}
#[derive(Deserialize)]
struct Part {
    text: String,
}

// --- HELPER: Pixel Difference Calculator ---
fn calculate_diff(img1: &DynamicImage, img2: &DynamicImage) -> f32 {
    let (w, h) = img1.dimensions();
    if (w, h) != img2.dimensions() { return 1.0; } 

    let mut diff_sum: u64 = 0;
    let mut total_pixels: u64 = 0;
    
    // Check every 4th pixel for performance
    for x in (0..w).step_by(4) {
        for y in (0..h).step_by(4) {
            let p1 = img1.get_pixel(x, y);
            let p2 = img2.get_pixel(x, y);
            
            let r_diff = (p1[0] as i32 - p2[0] as i32).abs();
            let g_diff = (p1[1] as i32 - p2[1] as i32).abs();
            let b_diff = (p1[2] as i32 - p2[2] as i32).abs();
            
            if r_diff > 20 || g_diff > 20 || b_diff > 20 {
                diff_sum += 1;
            }
            total_pixels += 1;
        }
    }
    
    if total_pixels == 0 { return 0.0; }
    diff_sum as f32 / total_pixels as f32
}

// --- COMMANDS: Overlay Management ---
#[tauri::command]
fn set_passthrough(window: tauri::Window, enabled: bool) -> Result<(), String> {
    // This tells the window manager to let mouse events pass through to windows below
    window.set_ignore_cursor_events(enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn enter_overlay_mode(window: tauri::Window, state: State<'_, OverlayState>) -> Result<(), String> {
    if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
        *state.original_bounds.lock().unwrap() = Some((pos.x, pos.y, size.width, size.height));
    }
    let _ = window.set_decorations(false);
    let _ = window.set_always_on_top(true);
    let _ = window.set_fullscreen(true); 
    Ok(())
}

#[tauri::command]
async fn exit_overlay_mode(window: tauri::Window, state: State<'_, OverlayState>) -> Result<(), String> {
    let _ = window.set_fullscreen(false);
    let _ = window.set_always_on_top(false);
    let _ = window.set_decorations(true); 
    
    // Ensure we catch mouse events again when exiting overlay
    let _ = window.set_ignore_cursor_events(false);

    let bounds = *state.original_bounds.lock().unwrap();
    if let Some((x, y, w, h)) = bounds {
        let _ = window.set_position(tauri::Position::Physical(tauri::PhysicalPosition { x, y }));
        let _ = window.set_size(tauri::Size::Physical(tauri::PhysicalSize { width: w, height: h }));
    }
    Ok(())
}

// --- COMMAND: Start Reality Hook (MULTI-FRAME BUFFER + CoT) ---
#[tauri::command]
async fn start_reality_hook(
    app: AppHandle,
    x: f32, y: f32, w: f32, h: f32,
    prompt: String,
    state: State<'_, RealityState>
) -> Result<String, String> {

    dotenv::dotenv().ok();
    let key = std::env::var("GEMINI_API_KEY").unwrap_or_default();
    
    let mut current_session = state.session_id.lock().unwrap();
    *current_session += 1;
    let my_session_id = *current_session;
    drop(current_session); 
    
    println!("👁️ Reality Hook Started (Session #{}): {}", my_session_id, prompt);

    let session_checker = state.session_id.clone();

    tauri::async_runtime::spawn(async move {
        let client = reqwest::Client::new();
        
        let mut last_processed_img: Option<DynamicImage> = None;
        let mut buffered_frames: Vec<DynamicImage> = Vec::new();
        
        let mut last_api_call = Instant::now() - Duration::from_secs(60); 
        let mut interval = tokio::time::interval(Duration::from_secs(2)); 

        loop {
            interval.tick().await;

            let active_id = *session_checker.lock().unwrap();
            if active_id != my_session_id {
                println!("💀 Thread #{} killed by new session #{}", my_session_id, active_id);
                break;
            }
            if active_id == 0 {
                println!("🛑 Thread #{} stopped by user", my_session_id);
                break;
            }

            let screens = match Screen::all() {
                Ok(s) => s,
                Err(_) => continue,
            };
            let screen = match screens.first() {
                Some(s) => s,
                None => continue,
            };

            let capture_result = screen.capture_area(
                screen.display_info.x + x as i32,
                screen.display_info.y + y as i32,
                w as u32,
                h as u32,
            );

            if let Ok(image_buf) = capture_result {
                let current_img = DynamicImage::ImageRgba8(image_buf);
                
                let diff_score = if let Some(ref baseline) = last_processed_img {
                    calculate_diff(baseline, &current_img)
                } else {
                    1.0 
                };

                if last_api_call.elapsed().as_secs() < 20 {
                    if diff_score > 0.02 {
                        println!("📸 Buffering frame... (Buffer size: {})", buffered_frames.len() + 1);
                        buffered_frames.push(current_img.clone());
                        if buffered_frames.len() > 5 {
                            buffered_frames.remove(0); 
                        }
                    }
                    continue; 
                }

                if buffered_frames.is_empty() && diff_score <= 0.02 && last_processed_img.is_some() {
                    continue;
                }

                buffered_frames.push(current_img.clone());

                println!("📤 Sending {} frames to Gemini...", buffered_frames.len());

                let mut parts_vec = Vec::new();
                
                parts_vec.push(json!({
                    "text": format!(
                        "GOAL: Check this sequence of images for condition: '{}'\n\
                         STEP 1: Briefly describe the sequence of images.\n\
                         STEP 2: Did ANY of the images show the target state (e.g. '0', '00:00')?\n\
                         STEP 3: If YES, output 'TRIGGER'. If NO, output 'PASS'.", 
                        prompt
                    )
                }));

                for img in &buffered_frames {
                    let mut buffer = Vec::new();
                    if img.write_to(&mut Cursor::new(&mut buffer), ImageOutputFormat::Png).is_ok() {
                        let b64 = general_purpose::STANDARD.encode(&buffer);
                        parts_vec.push(json!({
                            "inline_data": { "mime_type": "image/png", "data": b64 }
                        }));
                    }
                }

                let payload = json!({ "contents": [{ "parts": parts_vec }] });

                let url = format!(
                    "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key={}",
                    key
                );

                match client.post(&url).json(&payload).send().await {
                    Ok(res) => {
                        last_api_call = Instant::now(); 
                        last_processed_img = Some(current_img); 
                        buffered_frames.clear(); 

                        if res.status().is_success() {
                            if let Ok(gemini_data) = res.json::<GeminiResponse>().await {
                                if let Some(candidates) = gemini_data.candidates {
                                    if let Some(first) = candidates.first() {
                                        if let Some(part) = first.content.parts.first() {
                                            let raw_text = part.text.trim();
                                            
                                            println!("--------------------------------------------------");
                                            println!("🤖 GEMINI THOUGHTS:\n{}", raw_text);
                                            println!("--------------------------------------------------");

                                            if raw_text.to_uppercase().contains("TRIGGER") {
                                                println!("🚨 TRIGGER CONFIRMED!");
                                                let _ = app.emit("reality-trigger", "TRIGGERED");
                                            } else {
                                                println!("✅ Condition NOT met yet.");
                                            }
                                        }
                                    }
                                }
                            }
                        } else {
                            if res.status() == 429 {
                                println!("⚠️ Quota Hit! Adding 30s penalty delay...");
                                last_api_call = Instant::now() + Duration::from_secs(30);
                            }
                            let err = res.text().await.unwrap_or_default();
                            println!("❌ API Error: {}", err);
                        }
                    }
                    Err(e) => println!("❌ Network Error: {}", e),
                }
            }
        }
    });

    Ok("Hook Active".to_string())
}

#[tauri::command]
fn stop_reality_hook(state: State<RealityState>) {
    let mut current_session = state.session_id.lock().unwrap();
    *current_session = 0; 
    println!("🛑 Reality Hook Stop Signal Sent (Session Reset)");
}

// --- Command: Feed Data ---
#[tauri::command]
fn add_knowledge(text: String, state: State<KnowledgeBase>) -> String {
    let mut db = state.data.lock().unwrap();
    db.push(text);
    drop(db);
    state.save();
    "Saved to Brain.".to_string()
}

// --- Command: Get All Data ---
#[tauri::command]
fn get_knowledge(state: State<KnowledgeBase>) -> Vec<String> {
    let db = state.data.lock().unwrap();
    db.clone()
}

// --- Command: Delete Item ---
#[tauri::command]
fn delete_knowledge(index: usize, state: State<KnowledgeBase>) -> String {
    let mut db = state.data.lock().unwrap();
    if index < db.len() {
        db.remove(index);
        drop(db);
        state.save();
        "Item deleted.".to_string()
    } else {
        "Index out of bounds.".to_string()
    }
}

// --- Command: Update Item ---
#[tauri::command]
fn update_knowledge(index: usize, new_text: String, state: State<KnowledgeBase>) -> String {
    let mut db = state.data.lock().unwrap();
    if index < db.len() {
        db[index] = new_text;
        drop(db);
        state.save();
        "Memory updated.".to_string()
    } else {
        "Index out of bounds.".to_string()
    }
}

#[tauri::command]
fn clear_knowledge(state: State<KnowledgeBase>) -> String {
    let mut db = state.data.lock().unwrap();
    db.clear();
    drop(db);
    state.save();
    "Brain wiped.".to_string()
}

// --- NEW COMMAND: Manual Ghost Trigger ---
#[tauri::command]
fn start_ghost_listening(state: State<Arc<GhostState>>) {
    let mut last_time = state.last_toggle.lock().unwrap();
    if last_time.elapsed() < Duration::from_millis(500) {
        println!("🚫 Rust: Ignoring double start request");
        return;
    }
    *last_time = Instant::now();

    let mut listening = state.is_listening.lock().unwrap();
    *listening = true;
    let mut buf = state.buffer.lock().unwrap();
    buf.clear();
    println!("👂 Ghost Listener Activated Manually");
}

#[tauri::command]
fn stop_ghost_listening(state: State<Arc<GhostState>>) {
    let mut last_time = state.last_toggle.lock().unwrap();
    if last_time.elapsed() < Duration::from_millis(500) {
        println!("🚫 Rust: Ignoring double stop request");
        return;
    }
    *last_time = Instant::now();

    let mut listening = state.is_listening.lock().unwrap();
    *listening = false;
    println!("🛑 Ghost Listener Stopped Manually");
}

#[tauri::command]
fn hide_window(window: tauri::Window) {
    let _ = window.hide();
}

// --- PHANTOM UI COMMANDS ---
#[derive(serde::Serialize)]
struct WindowData {
    hwnd: usize,
    x: i32,
    y: i32,
}

// "Peel Away" Z-Order logic to reliably find target window
#[tauri::command]
fn get_window_under_cursor(x: i32, y: i32) -> Result<WindowData, String> {
    unsafe {
        let current_pid = GetCurrentProcessId();
        let mut target_hwnd = std::ptr::null_mut();
        
        // 1. Start from the very top of the Z-order
        let mut hwnd = GetTopWindow(std::ptr::null_mut());

        // 2. Loop down until we find a window that:
        //    a. Is visible
        //    b. Contains our point (x, y)
        //    c. DOES NOT belong to our process (is not the overlay)
        while !hwnd.is_null() {
            if IsWindowVisible(hwnd) != 0 {
                let mut rect = RECT::default();
                if GetWindowRect(hwnd, &mut rect) != 0 {
                    // Check if point is inside this window's rect
                    if x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom {
                        let mut window_pid = 0;
                        GetWindowThreadProcessId(hwnd, &mut window_pid);

                        if window_pid != current_pid {
                            target_hwnd = hwnd;
                            break; 
                        }
                    }
                }
            }
            // Move to the next window in Z-order
            hwnd = GetWindow(hwnd, GW_HWNDNEXT);
        }

        if target_hwnd.is_null() {
            return Err("No external window found under cursor".into());
        }

        // 3. Ensure we get the root parent (Taskbar item) just in case we hit a child control
        let root_hwnd = GetAncestor(target_hwnd, GA_ROOT);
        
        let mut rect = RECT::default();
        if GetWindowRect(root_hwnd, &mut rect) == 0 {
             return Err("Could not get window rect".into());
        }

        Ok(WindowData {
            hwnd: root_hwnd as usize,
            x: rect.left,
            y: rect.top,
        })
    }
}

#[tauri::command]
fn get_window_pos(hwnd: usize) -> Result<serde_json::Value, String> {
    unsafe {
        let hwnd_ptr = hwnd as HWND;
        let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        
        if GetWindowRect(hwnd_ptr, &mut rect) != 0 {
            Ok(json!({ 
                "x": rect.left, 
                "y": rect.top,
                "w": rect.right - rect.left,
                "h": rect.bottom - rect.top
            }))
        } else {
            Err("Window not found".into())
        }
    }
}
// --- Rewind Recorder ---
#[tauri::command]
async fn save_rewind_frame(state: State<'_, RewindState>) -> Result<String, String> {
    let screens = Screen::all().map_err(|e| e.to_string())?;
    let screen = screens.first().ok_or("No screen")?;
    let image = screen.capture_area(
        screen.display_info.x,
        screen.display_info.y,
        screen.display_info.width,
        screen.display_info.height,
    ).map_err(|e| e.to_string())?;

    let dynamic_image = image::DynamicImage::ImageRgba8(image);
    let resized = dynamic_image.resize(
        1280,
        720,
        image::imageops::FilterType::Triangle,
    );

    let mut buffer = Vec::new();
    resized.write_to(&mut Cursor::new(&mut buffer), ImageOutputFormat::Jpeg(85))
        .map_err(|e| e.to_string())?;
    let b64 = general_purpose::STANDARD.encode(&buffer);

    let mut history = state.frames.lock().unwrap();
    if history.len() >= 600 {
        history.pop_front();
    }
    history.push_back(format!("data:image/jpeg;base64,{}", b64));

    Ok(format!("Recorded. Buffer: {}/600", history.len()))
}

#[tauri::command]
async fn ask_rewind(user_prompt: String, state: State<'_, RewindState>) -> Result<String, String> {
    dotenv::dotenv().ok();
    let key = std::env::var("GEMINI_API_KEY").unwrap_or_default();
    let client = reqwest::Client::new();
    let history_snapshot: Vec<String> = {
        let history = state.frames.lock().unwrap();
        history.iter().step_by(5).cloned().collect()
    };

    if history_snapshot.is_empty() {
        return Ok("Rewind buffer is empty. Turn on recording first.".to_string());
    }

    let mut parts_vec = Vec::new();
    parts_vec.push(json!({
        "text": format!(
            "Timelapse analysis (1 frame/5s). USER QUESTION: {}",
            user_prompt
        )
    }));

    for img in history_snapshot {
        let clean_b64 = img.split(',').last().unwrap_or(&img).trim().to_string();
        parts_vec.push(json!({
            "inline_data": { "mime_type": "image/jpeg", "data": clean_b64 }
        }));
    }

    let payload = json!({ "contents": [{ "parts": parts_vec }] });
    
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key={}",
        key
    );

    let response = client.post(url).json(&payload).send().await.map_err(|e| e.to_string())?;

    if !response.status().is_success() {
        let error_text = response.text().await.unwrap_or_default();
        println!("❌ Rewind API Error: {}", error_text);
        return Err(format!("API Error: {}", error_text));
    }

    let gemini_data: GeminiResponse = response.json().await.map_err(|e| e.to_string())?;
    let answer = gemini_data.candidates
        .and_then(|c| c.into_iter().next())
        .and_then(|c| c.content.parts.into_iter().next())
        .map(|p| p.text)
        .ok_or("No text response")?;

    Ok(answer)
}

// --- Command 1: Capture ---
#[tauri::command]
async fn capture_screen(x: f32, y: f32, w: f32, h: f32) -> Result<String, String> {
    let screens = Screen::all().map_err(|e| format!("Screens error: {}", e))?;
    let screen = screens.first().ok_or("No screen")?;
    let image = screen.capture_area(
        screen.display_info.x,
        screen.display_info.y,
        screen.display_info.width,
        screen.display_info.height,
    ).map_err(|e| e.to_string())?;

    let mut dynamic_image = image::DynamicImage::ImageRgba8(image);

    if w > 0.0 && h > 0.0 {
        let scale = screen.display_info.scale_factor as f32;
        dynamic_image = dynamic_image.crop(
            (x * scale) as u32,
            (y * scale) as u32,
            (w * scale) as u32,
            (h * scale) as u32,
        );
    }

    if dynamic_image.width() > 1920 {
        dynamic_image = dynamic_image.resize(
            1920,
            1080,
            image::imageops::FilterType::Triangle,
        );
    }

    let mut buffer = Vec::new();
    dynamic_image.write_to(&mut Cursor::new(&mut buffer), ImageOutputFormat::Png)
        .map_err(|e| e.to_string())?;
    let b64 = general_purpose::STANDARD.encode(&buffer);
    Ok(format!("data:image/png;base64,{}", b64))
}

#[tauri::command]
async fn ask_gemini(
    images: Vec<String>,
    user_prompt: String,
    state: State<'_, KnowledgeBase>,
) -> Result<String, String> {
    dotenv::dotenv().ok();
    let key = std::env::var("GEMINI_API_KEY").unwrap_or_default();
    let client = reqwest::Client::new();
    let knowledge_context = {
        let db = state.data.lock().unwrap();
        db.join("\n\n---\n\n")
    };

    let enhanced_prompt = if knowledge_context.is_empty() {
        user_prompt
    } else {
        format!(
            "SYSTEM INSTRUCTION: You are a Ghost Pilot with access to a PRIVATE KNOWLEDGE BASE.\n\
             \n\
             === PRIVATE KNOWLEDGE BASE START ===\n\
             {}\n\
             === PRIVATE KNOWLEDGE BASE END ===\n\
             \n\
             RULE 1: SEARCH the Private Knowledge Base FIRST.\n\
             RULE 2: If found, use the info seamlessly without announcing the source.\n\
             RULE 3: If not found, use general training.\n\
             \n\
             USER REQUEST: {}",
            knowledge_context,
            user_prompt
        )
    };

    let mut parts_vec = Vec::new();
    parts_vec.push(json!({ "text": enhanced_prompt }));

    for img in images {
        let clean_b64 = img.split(',').last().unwrap_or(&img).trim().to_string();
        parts_vec.push(json!({
            "inline_data": { 
                "mime_type": "image/png", 
                "data": clean_b64 
            }
        }));
    }

    let payload = json!({ "contents": [{ "parts": parts_vec }] });
    
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key={}",
        key
    );

    let response = client.post(url).json(&payload).send().await.map_err(|e| e.to_string())?;

    if !response.status().is_success() {
        let error_text = response.text().await.unwrap_or_default();
        println!("❌ Gemini API Error: {}", error_text); 
        return Err(format!("API Error: {}", error_text));
    }

    let gemini_data: GeminiResponse = response.json().await.map_err(|e| e.to_string())?;
    let answer = gemini_data.candidates
        .and_then(|c| c.into_iter().next())
        .and_then(|c| c.content.parts.into_iter().next())
        .map(|p| p.text)
        .ok_or("No text response")?;

    Ok(answer)
}

#[tauri::command]
async fn ghost_type(text: String) -> Result<(), String> {
    println!("👻 PREPARING TO TYPE: {}", text);
    let mut input_bot = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
    
    let mut chars = text.chars().peekable();
    let mut buffer = String::new();

    while let Some(c) = chars.next() {
        if (c == '{' || c == '[') && chars.peek() == Some(&c) {
            // Flush any normal text buffered so far
            if !buffer.is_empty() {
                let _ = input_bot.text(&buffer);
                buffer.clear();
            }
            chars.next(); // Skip the second opening brace/bracket
            
            let closing_char = if c == '{' { '}' } else { ']' };
            let mut tag_content = String::new();
            let mut closed_successfully = false;
            
            while let Some(inner_c) = chars.next() {
                if inner_c == closing_char && chars.peek() == Some(&closing_char) {
                    chars.next(); // Skip the second closing brace/bracket
                    closed_successfully = true;
                    break;
                }
                tag_content.push(inner_c);
            }

            if closed_successfully {
                match tag_content.trim().to_uppercase().as_str() {
                    "TAB" => { let _ = input_bot.key(EnigoKey::Tab, Direction::Click); },
                    "ENTER" | "RETURN" => { let _ = input_bot.key(EnigoKey::Return, Direction::Click); },
                    "ESC" | "ESCAPE" => { let _ = input_bot.key(EnigoKey::Escape, Direction::Click); },
                    "BACKSPACE" => { let _ = input_bot.key(EnigoKey::Backspace, Direction::Click); },
                    "UP" => { let _ = input_bot.key(EnigoKey::UpArrow, Direction::Click); },
                    "DOWN" => { let _ = input_bot.key(EnigoKey::DownArrow, Direction::Click); },
                    "LEFT" => { let _ = input_bot.key(EnigoKey::LeftArrow, Direction::Click); },
                    "RIGHT" => { let _ = input_bot.key(EnigoKey::RightArrow, Direction::Click); },
                    _ => { 
                        // If it's an unknown tag, type it out literally as it was in the source
                        let _ = input_bot.text(&format!("{}{}{}{}{}", c, c, tag_content, closing_char, closing_char)); 
                    }
                }
            } else {
                // If tag wasn't closed properly, type the opening chars and content literally
                let _ = input_bot.text(&format!("{}{}{}", c, c, tag_content));
            }
        } else {
            buffer.push(c);
        }
    }
    
    // Flush remaining buffer
    if !buffer.is_empty() {
        let _ = input_bot.text(&buffer);
    }
    println!("✅ TYPING COMPLETE");
    Ok(())
}

#[tauri::command]
async fn ghost_click(x: i32, y: i32) -> Result<(), String> {
    let mut input_bot = Enigo::new(&Settings::default()).map_err(|e| e.to_string())?;
    let _ = input_bot.move_mouse(x, y, Coordinate::Abs);
    let _ = input_bot.button(enigo::Button::Left, Direction::Click);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let ghost_state = Arc::new(GhostState {
        is_listening: Mutex::new(false),
        buffer: Mutex::new(String::new()),
        last_toggle: Mutex::new(Instant::now() - Duration::from_secs(1)),
    });

    let ghost_state_setup = ghost_state.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(move |app| {
            let app_data_dir = app.path().app_data_dir().expect("failed to resolve app data dir");
            let brain_path = app_data_dir.join("brain.json");
            app.manage(KnowledgeBase::new(brain_path));

            // --- RDEV (Native Key Listener) ---
            let app_handle = app.handle().clone();
            let state_for_thread = ghost_state_setup.clone();

            std::thread::spawn(move || {
                let mut is_alt = false;
                let mut is_shift = false;
                let mut is_ctrl = false;
                let mut is_cmd = false;

                if let Err(error) = listen(move |event| {
                    match event.event_type {
                        EventType::KeyPress(RdevKey::Alt) => is_alt = true,
                        EventType::KeyRelease(RdevKey::Alt) => is_alt = false,
                        EventType::KeyPress(RdevKey::ShiftLeft) | EventType::KeyPress(RdevKey::ShiftRight) => is_shift = true,
                        EventType::KeyRelease(RdevKey::ShiftLeft) | EventType::KeyRelease(RdevKey::ShiftRight) => is_shift = false,
                        EventType::KeyPress(RdevKey::ControlLeft) | EventType::KeyPress(RdevKey::ControlRight) => is_ctrl = true,
                        EventType::KeyRelease(RdevKey::ControlLeft) | EventType::KeyRelease(RdevKey::ControlRight) => is_ctrl = false,
                        EventType::KeyPress(RdevKey::MetaLeft) | EventType::KeyPress(RdevKey::MetaRight) => is_cmd = true,
                        EventType::KeyRelease(RdevKey::MetaLeft) | EventType::KeyRelease(RdevKey::MetaRight) => is_cmd = false,
                        _ => {}
                    }

                    // --- Manual Key Handling ---
                    if let EventType::KeyPress(RdevKey::KeyS) = event.event_type {
                        if is_alt {
                            if is_shift {
                                // GHOST MODE
                                *state_for_thread.is_listening.lock().unwrap() = true;
                                state_for_thread.buffer.lock().unwrap().clear();
                                if let Some(window) = app_handle.get_webview_window("main") {
                                    let _ = window.show();
                                }
                                let _ = app_handle.emit("trigger-insert", ());
                                return;
                            } else {  
                                let _ = app_handle.emit("trigger-ask", ());
                                return;
                            }
                        }
                    }

                    if let EventType::KeyPress(RdevKey::Escape) = event.event_type {
                        let mut listening = state_for_thread.is_listening.lock().unwrap();
                        if *listening {
                            println!("🛑 Kill Switch");
                            *listening = false;
                            state_for_thread.buffer.lock().unwrap().clear();
                            let _ = app_handle.emit("ghost-cancelled", "escape");
                            return;
                        }
                    }

                    // --- MOVED UP SO IT IS ACCESSIBLE TO ALL KEYS ---
                    let mut listening = state_for_thread.is_listening.lock().unwrap();
                    let mut buf = state_for_thread.buffer.lock().unwrap();
                    
                    if *listening {
                        if let EventType::KeyPress(key) = event.event_type {
                            match key {
                                RdevKey::Escape => {} 
                                RdevKey::Return | RdevKey::KpReturn => {
                                    let prompt = buf.clone();
                                    
                                    if !prompt.trim().is_empty() {
                                        *listening = false;
                                        buf.clear();
                                        
                                        // --- DELETE TYPED TEXT & NEWLINE ---
                                        let prompt_len = prompt.chars().count();
                                        std::thread::spawn(move || {
                                            if let Ok(mut bot) = Enigo::new(&Settings::default()) {
                                                // We backspace (prompt_len + 1) to remove the chars + the newline created by Enter
                                                for _ in 0..=(prompt_len) {
                                                    let _ = bot.key(EnigoKey::Backspace, Direction::Click);
                                                    std::thread::sleep(Duration::from_millis(5));
                                                }
                                            }
                                        });

                                        let _ = app_handle.emit("ghost-captured-input", prompt);
                                    } else {
                                        *listening = false;
                                        buf.clear();
                                        let _ = app_handle.emit("ghost-cancelled", "empty");
                                    }
                                }
                                RdevKey::KeyV => {
                                    if is_ctrl || is_cmd {
                                        if let Ok(mut clipboard) = Clipboard::new() {
                                            if let Ok(text) = clipboard.get_text() {
                                                let clean_text = text.replace('\0', ""); 
                                                buf.push_str(&clean_text);
                                                let _ = app_handle.emit("ghost-typing-update", buf.clone());
                                            }
                                        }
                                    } else {
                                        let char_to_add = if is_shift { "V" } else { "v" };
                                        buf.push_str(char_to_add);
                                        let _ = app_handle.emit("ghost-typing-update", buf.clone());
                                    }
                                }
                                RdevKey::Backspace => {
                                    buf.pop();
                                    let _ = app_handle.emit("ghost-typing-update", buf.clone());
                                }
                                RdevKey::Space => {
                                    buf.push(' ');
                                    let _ = app_handle.emit("ghost-typing-update", buf.clone());
                                }
                                _ => {
                                    if let Some(s) = event.name {
                                        if !s.chars().any(|c| c.is_control()) {
                                            buf.push_str(&s);
                                            let _ = app_handle.emit("ghost-typing-update", buf.clone());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }) {
                    println!("Error: {:?}", error);
                }
            });

            #[cfg(desktop)]
            {
                // GLOBAL SHORTCUTS
                let _ghost_state_handler = ghost_state_setup.clone();
                app.handle().plugin(
                    tauri_plugin_global_shortcut::Builder::new()
                        .with_handler(move |app, shortcut, event| {
                            if event.state == ShortcutState::Pressed {
                                if shortcut.matches(Modifiers::ALT | Modifiers::SHIFT, Code::KeyS) {
                                    let _ = app.emit("trigger-insert", ());
                                }
                                if shortcut.matches(Modifiers::ALT, Code::KeyS) {
                                    let _ = app.emit("trigger-ask", ());
                                }
                                if shortcut.matches(Modifiers::ALT, Code::KeyM) {
                                    let _ = app.emit("trigger-mimic", ());
                                }
                                if shortcut.matches(Modifiers::ALT, Code::KeyR) {                                     
                                    let _ = app.emit("trigger-record", ());
                                }
                                if shortcut.matches(Modifiers::ALT, Code::KeyP) {
                                    let _ = app.emit("trigger-automation", ());
                                }
                                if shortcut.matches(Modifiers::ALT, Code::KeyT) { 
                                    let _ = app.emit("trigger-toggle-passthrough", ());
                                }
                            }
                        })
                        .build(),
                )?;

                let shortcut_manager = app.global_shortcut();
                let _ = shortcut_manager.unregister_all();
                if let Err(_e) = shortcut_manager.register("Alt+S") {}
                if let Err(_e) = shortcut_manager.register("Alt+Shift+S") {}
                if let Err(_e) = shortcut_manager.register("Alt+M") {}
                if let Err(_e) = shortcut_manager.register("Alt+R") {}
                if let Err(_e) = shortcut_manager.register("Alt+P") {}
                if let Err(_e) = shortcut_manager.register("Alt+T") {} 
            }
            Ok(())
        })
        .manage(ghost_state)
        .manage(RealityState { session_id: Arc::new(Mutex::new(0)) })
        .manage(RewindState { frames: Mutex::new(VecDeque::with_capacity(600)) })
        .manage(OverlayState { original_bounds: Mutex::new(None) }) 
        .invoke_handler(tauri::generate_handler![
            capture_screen,
            ask_gemini,
            ghost_type,
            ghost_click,
            add_knowledge,
            clear_knowledge,
            save_rewind_frame,
            ask_rewind,
            get_knowledge,
            delete_knowledge,
            update_knowledge,
            start_ghost_listening,
            stop_ghost_listening,
            hide_window,
            start_reality_hook,
            stop_reality_hook,
            enter_overlay_mode,
            exit_overlay_mode,
            get_window_under_cursor,
            get_window_pos,
            set_passthrough
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}