/**
 * Browser-side visual overlay (SVG cursor, click ripple, DOM highlight box, bottom subtitle bar).
 */

export interface OverlayWindow extends Window {
  __AI_VERIFY_OVERLAY_INSTALLED__?: boolean;
  __aiVerify?: {
    moveCursor(x: number, y: number): void;
    clickRipple(x: number, y: number): void;
    setSubtitle(badge: string, text: string): void;
    setHighlight(rect: { x: number; y: number; width: number; height: number } | null, tag: string): void;
  };
}

export const OVERLAY_INIT_SCRIPT = (): void => {
  const win = window as OverlayWindow;
  if (win.__AI_VERIFY_OVERLAY_INSTALLED__) return;
  win.__AI_VERIFY_OVERLAY_INSTALLED__ = true;

  function ensureOverlay(): HTMLElement | null {
    if (!document.body) return null;
    let root = document.getElementById("__ai_verify_root");
    if (root) return root;

    if (!document.getElementById("__ai_verify_style")) {
      const style = document.createElement("style");
      style.id = "__ai_verify_style";
      style.textContent = `
      #__ai_verify_root { position:fixed; inset:0; pointer-events:none; z-index:2147483647; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; }
      #__ai_cursor { position:fixed; top:0; left:0; width:28px; height:28px; transform:translate(-3px,-3px); transition:transform .03s linear; filter:drop-shadow(0 2px 4px rgba(0,0,0,.45)); }
      .__ai_ripple { position:fixed; width:14px; height:14px; margin:-7px 0 0 -7px; border-radius:9999px; border:3px solid #E11D48; background:rgba(225,29,72,.25); animation:__ai_ripple_anim .55s ease-out forwards; }
      @keyframes __ai_ripple_anim { 0%{transform:scale(.6);opacity:1} 100%{transform:scale(3.6);opacity:0} }
      #__ai_highlight { position:fixed; display:none; border:3.5px solid #E11D48; border-radius:8px; background:rgba(225,29,72,.08); box-shadow:0 0 0 3px rgba(255,255,255,.85),0 8px 24px rgba(225,29,72,.28); box-sizing:border-box; }
      #__ai_highlight_tag { position:absolute; right:-2px; top:-32px; background:#E11D48; color:#FFF; font-size:13px; font-weight:700; padding:4px 10px; border-radius:6px; white-space:nowrap; box-shadow:0 2px 8px rgba(0,0,0,.3); }
      #__ai_subtitle { position:fixed; left:50%; bottom:22px; transform:translateX(-50%); max-width:88vw; background:rgba(15,23,42,.92); color:#F8FAFC; border:1.5px solid rgba(248,250,252,.22); border-radius:10px; padding:10px 18px; font-size:16px; line-height:1.4; font-weight:600; text-align:center; box-shadow:0 10px 28px rgba(0,0,0,.45); display:none; }
      #__ai_subtitle .__ai_sub_badge { display:inline-block; background:#E11D48; color:#FFF; font-size:12px; font-weight:800; padding:2px 8px; border-radius:5px; margin-right:8px; vertical-align:middle; }
    `;
      document.head.appendChild(style);
    }

    root = document.createElement("div");
    root.id = "__ai_verify_root";

    const highlight = document.createElement("div");
    highlight.id = "__ai_highlight";
    const highlightTag = document.createElement("div");
    highlightTag.id = "__ai_highlight_tag";
    highlight.appendChild(highlightTag);

    const subtitle = document.createElement("div");
    subtitle.id = "__ai_subtitle";

    const cursor = document.createElement("div");
    cursor.id = "__ai_cursor";
    const svgNs = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNs, "svg");
    svg.setAttribute("viewBox", "0 0 28 28");
    svg.setAttribute("width", "28");
    svg.setAttribute("height", "28");
    const pathEl = document.createElementNS(svgNs, "path");
    pathEl.setAttribute("d", "M4 2 L4 23 L10.2 17.4 L14.6 25.5 L17.9 23.8 L13.4 15.8 L21.5 15.2 Z");
    pathEl.setAttribute("fill", "#111827");
    pathEl.setAttribute("stroke", "#FFFFFF");
    pathEl.setAttribute("stroke-width", "2");
    pathEl.setAttribute("stroke-linejoin", "round");
    svg.appendChild(pathEl);
    cursor.appendChild(svg);

    root.append(highlight, subtitle, cursor);
    document.body.appendChild(root);
    return root;
  }

  win.__aiVerify = {
    moveCursor(x: number, y: number) {
      ensureOverlay();
      const el = document.getElementById("__ai_cursor");
      if (el) {
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
      }
    },
    clickRipple(x: number, y: number) {
      const root = ensureOverlay();
      if (!root) return;
      const r = document.createElement("div");
      r.className = "__ai_ripple";
      r.style.left = `${x}px`;
      r.style.top = `${y}px`;
      root.appendChild(r);
      setTimeout(() => r.remove(), 600);
    },
    setSubtitle(badge: string, text: string) {
      ensureOverlay();
      const sub = document.getElementById("__ai_subtitle");
      if (!sub) return;
      if (!text) {
        sub.style.display = "none";
        return;
      }
      sub.style.display = "block";
      sub.replaceChildren();
      if (badge) {
        const span = document.createElement("span");
        span.className = "__ai_sub_badge";
        span.textContent = badge;
        sub.appendChild(span);
      }
      sub.appendChild(document.createTextNode(text));
    },
    setHighlight(rect, tag) {
      ensureOverlay();
      const box = document.getElementById("__ai_highlight");
      const tagEl = document.getElementById("__ai_highlight_tag");
      if (!box || !tagEl) return;
      if (!rect) {
        box.style.display = "none";
        return;
      }
      const pad = 6;
      const left = Math.max(2, rect.x - pad);
      const top = Math.max(2, rect.y - pad);
      const width = Math.max(8, rect.width + pad * 2);
      const height = Math.max(8, rect.height + pad * 2);
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
      box.style.display = "block";
      tagEl.textContent = tag || "";
      tagEl.style.display = tag ? "block" : "none";
      tagEl.style.top = top < 36 ? `${height + 6}px` : "-32px";
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureOverlay);
  } else {
    ensureOverlay();
  }
};
