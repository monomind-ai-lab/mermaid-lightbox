/* Mermaid View by Monomind. Copyright (C) 2026 Monomind. GPL-3.0 with a section 7(b) attribution term; see NOTICE. */

"use strict";

const { Plugin, Modal, PluginSettingTab, Setting, setIcon } = require("obsidian");

const DEFAULT_SETTINGS = {
  zincTheme: true,
};

const MIN_SCALE = 0.1;
const MAX_SCALE = 10;
const ZOOM_STEP = 1.25;
const PAN_STEP = 64;
const STAGE_PADDING = 56;

/**
 * Resolve natural SVG dimensions and a clean full-diagram viewBox,
 * even if Obsidian's built-in Pele zoom previously cropped viewBox inline.
 */
function resolveSvgGeometry(svgEl, cachedViewBox) {
  const attrW = parseFloat(svgEl.getAttribute("width") || "");
  const attrH = parseFloat(svgEl.getAttribute("height") || "");
  const rawVb = cachedViewBox || svgEl.getAttribute("viewBox") || "";
  const parts = rawVb
    .trim()
    .split(/[\s,]+/)
    .map(Number);

  const hasValidVb =
    parts.length === 4 && parts.every((n) => Number.isFinite(n)) && parts[2] > 0 && parts[3] > 0;

  if (hasValidVb) {
    const [vx, vy, vw, vh] = parts;
    // If Pele cropped viewBox smaller than natural width/height attributes, restore full bounds
    if (
      Number.isFinite(attrW) &&
      Number.isFinite(attrH) &&
      attrW > 0 &&
      attrH > 0 &&
      !cachedViewBox &&
      (vw < attrW * 0.98 || vh < attrH * 0.98)
    ) {
      return {
        viewBox: `0 0 ${attrW} ${attrH}`,
        width: attrW,
        height: attrH,
      };
    }
    return {
      viewBox: `${vx} ${vy} ${vw} ${vh}`,
      width: vw,
      height: vh,
    };
  }

  if (Number.isFinite(attrW) && Number.isFinite(attrH) && attrW > 0 && attrH > 0) {
    return {
      viewBox: `0 0 ${attrW} ${attrH}`,
      width: attrW,
      height: attrH,
    };
  }

  try {
    const bbox = svgEl.getBBox();
    if (bbox.width > 0 && bbox.height > 0) {
      return {
        viewBox: `${bbox.x} ${bbox.y} ${bbox.width} ${bbox.height}`,
        width: bbox.width,
        height: bbox.height,
      };
    }
  } catch (_) {
    // Fallback below
  }

  const rect = svgEl.getBoundingClientRect();
  const w = Math.max(rect.width || 800, 100);
  const h = Math.max(rect.height || 600, 100);
  return { viewBox: `0 0 ${w} ${h}`, width: w, height: h };
}

class MermaidLightboxModal extends Modal {
  constructor(app, sourceSvg, cachedViewBox) {
    super(app);
    this.sourceSvg = sourceSvg;
    this.cachedViewBox = cachedViewBox;

    this.scale = 1;
    this.fitScale = 1;
    this.tx = 0;
    this.ty = 0;
    this.natW = 800;
    this.natH = 600;

    this.isPanning = false;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.startTx = 0;
    this.startTy = 0;

    this._cleanups = [];
  }

  onOpen() {
    const { modalEl, contentEl } = this;

    this.containerEl.addClass("mm-mlb-modal-container");
    modalEl.addClass("mm-mlb-modal");
    contentEl.empty();
    contentEl.addClass("mm-mlb-content");

    // Top toolbar
    const toolbar = contentEl.createDiv({ cls: "mm-mlb-toolbar" });

    const leftGroup = toolbar.createDiv({ cls: "mm-mlb-toolbar-group mm-mlb-title-group" });
    leftGroup.createSpan({ cls: "mm-mlb-title", text: "Mermaid View by Monomind" });

    const zoomGroup = toolbar.createDiv({ cls: "mm-mlb-toolbar-group" });

    const btnZoomOut = this._makeToolButton(zoomGroup, "minus", "Zoom out (-)", () => {
      this.zoomBy(1 / ZOOM_STEP);
    });
    btnZoomOut.addClass("mm-mlb-btn-zoom-out");

    this.zoomLabelEl = zoomGroup.createEl("button", {
      cls: "mm-mlb-zoom-readout",
      text: "100%",
      attr: { type: "button", "aria-label": "Reset zoom to fit (0)", title: "Reset to fit (0)" },
    });
    this.zoomLabelEl.addEventListener("click", () => this.resetToFit());

    const btnZoomIn = this._makeToolButton(zoomGroup, "plus", "Zoom in (+)", () => {
      this.zoomBy(ZOOM_STEP);
    });
    btnZoomIn.addClass("mm-mlb-btn-zoom-in");

    const actionGroup = toolbar.createDiv({ cls: "mm-mlb-toolbar-group" });

    this._makeToolButton(actionGroup, "scan", "Fit to view (0)", () => {
      this.resetToFit();
    });

    const btnActual = actionGroup.createEl("button", {
      cls: "mm-mlb-btn mm-mlb-btn-text",
      text: "1:1",
      attr: { type: "button", "aria-label": "Actual size 100% (1)", title: "Actual size 100% (1)" },
    });
    btnActual.addEventListener("click", () => this.setZoomCentered(1));

    this._makeToolButton(actionGroup, "x", "Close (Esc)", () => {
      this.close();
    });

    // Interactive pan/zoom stage
    // Keep the `.mermaid` class so user CSS snippets (like beautiful-mermaid.css) apply seamlessly
    this.stageEl = contentEl.createDiv({ cls: "mm-mlb-stage" });
    this.canvasEl = this.stageEl.createDiv({ cls: "mm-mlb-canvas mermaid" });

    const geom = resolveSvgGeometry(this.sourceSvg, this.cachedViewBox);
    this.natW = geom.width;
    this.natH = geom.height;

    const clonedSvg = this.sourceSvg.cloneNode(true);
    clonedSvg.setAttribute("viewBox", geom.viewBox);
    clonedSvg.setAttribute("width", String(this.natW));
    clonedSvg.setAttribute("height", String(this.natH));
    clonedSvg.style.width = `${this.natW}px`;
    clonedSvg.style.height = `${this.natH}px`;
    clonedSvg.style.maxWidth = "none";
    clonedSvg.style.maxHeight = "none";
    clonedSvg.style.margin = "0";
    clonedSvg.style.display = "block";
    clonedSvg.style.cursor = "inherit";
    clonedSvg.style.touchAction = "none";
    clonedSvg.style.userSelect = "none";

    this.svgEl = clonedSvg;
    this.canvasEl.appendChild(clonedSvg);

    // Subtle keyboard/gesture hint bar
    const hintBar = contentEl.createDiv({ cls: "mm-mlb-hint" });
    hintBar.setText("Drag to pan  ·  Scroll or + / − to zoom  ·  0 to fit  ·  Esc to close");

    this._bindStageInteractions();
    this._bindKeyboard();

    // Fit diagram on next frame once modal layout is painted
    const rafId = window.requestAnimationFrame(() => {
      this.resetToFit();
    });
    this._cleanups.push(() => window.cancelAnimationFrame(rafId));
  }

  onClose() {
    for (const fn of this._cleanups) {
      try {
        fn();
      } catch (_) {
        // ignore cleanup errors
      }
    }
    this._cleanups = [];
    this.contentEl.empty();
  }

  _makeToolButton(parent, iconName, label, onClick) {
    const btn = parent.createEl("button", {
      cls: "mm-mlb-btn",
      attr: {
        type: "button",
        "aria-label": label,
        title: label,
      },
    });
    setIcon(btn, iconName);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  _bindStageInteractions() {
    const stage = this.stageEl;

    // Wheel / trackpad pinch zoom toward cursor
    const onWheel = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = stage.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;

      // Trackpad pinch sets ctrlKey = true with smaller deltaY values
      const sensitivity = e.ctrlKey ? 0.01 : 0.0022;
      const factor = Math.exp(-e.deltaY * sensitivity);
      this.zoomAtPoint(this.scale * factor, cx, cy);
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    this._cleanups.push(() => stage.removeEventListener("wheel", onWheel));

    // Pointer drag-to-pan (works at every zoom level)
    const onPointerDown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.isPanning = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.startTx = this.tx;
      this.startTy = this.ty;
      stage.addClass("is-panning");
      try {
        stage.setPointerCapture(e.pointerId);
      } catch (_) {
        // ignore synthetic events without active pointerId
      }
    };

    const onPointerMove = (e) => {
      if (!this.isPanning) return;
      e.preventDefault();
      this.tx = this.startTx + (e.clientX - this.dragStartX);
      this.ty = this.startTy + (e.clientY - this.dragStartY);
      this._applyTransform();
    };

    const stopPanning = (e) => {
      if (!this.isPanning) return;
      this.isPanning = false;
      stage.removeClass("is-panning");
      try {
        if (stage.hasPointerCapture(e.pointerId)) {
          stage.releasePointerCapture(e.pointerId);
        }
      } catch (_) {
        // ignore
      }
    };

    stage.addEventListener("pointerdown", onPointerDown);
    stage.addEventListener("pointermove", onPointerMove);
    stage.addEventListener("pointerup", stopPanning);
    stage.addEventListener("pointercancel", stopPanning);
    this._cleanups.push(() => {
      stage.removeEventListener("pointerdown", onPointerDown);
      stage.removeEventListener("pointermove", onPointerMove);
      stage.removeEventListener("pointerup", stopPanning);
      stage.removeEventListener("pointercancel", stopPanning);
    });

    // Double-click inside stage toggles between Fit and 2x Fit around clicked point
    const onDblClick = (e) => {
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      if (Math.abs(this.scale - this.fitScale) < 0.05) {
        this.zoomAtPoint(Math.min(this.fitScale * 2, MAX_SCALE), cx, cy);
      } else {
        this.resetToFit();
      }
    };
    stage.addEventListener("dblclick", onDblClick);
    this._cleanups.push(() => stage.removeEventListener("dblclick", onDblClick));

    // Keep diagram centered cleanly if window resizes
    const onResize = () => this.resetToFit();
    window.addEventListener("resize", onResize);
    this._cleanups.push(() => window.removeEventListener("resize", onResize));
  }

  _bindKeyboard() {
    const onKeyDown = (e) => {
      // Do not hijack modifiers like Cmd+W / Cmd+Q
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const key = e.key;
      const code = e.code;

      if (key === "+" || key === "=" || code === "NumpadAdd") {
        e.preventDefault();
        e.stopPropagation();
        this.zoomBy(ZOOM_STEP);
      } else if (key === "-" || key === "_" || code === "NumpadSubtract") {
        e.preventDefault();
        e.stopPropagation();
        this.zoomBy(1 / ZOOM_STEP);
      } else if (key === "0" || code === "Numpad0") {
        e.preventDefault();
        e.stopPropagation();
        this.resetToFit();
      } else if (key === "1" || code === "Numpad1") {
        e.preventDefault();
        e.stopPropagation();
        this.setZoomCentered(1);
      } else if (key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        this.ty += PAN_STEP;
        this._applyTransform();
      } else if (key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        this.ty -= PAN_STEP;
        this._applyTransform();
      } else if (key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        this.tx += PAN_STEP;
        this._applyTransform();
      } else if (key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        this.tx -= PAN_STEP;
        this._applyTransform();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    this._cleanups.push(() => window.removeEventListener("keydown", onKeyDown, true));
  }

  resetToFit() {
    const rect = this.stageEl.getBoundingClientRect();
    const availW = Math.max(rect.width - STAGE_PADDING * 2, 120);
    const availH = Math.max(rect.height - STAGE_PADDING * 2, 120);

    const rawFit = Math.min(availW / this.natW, availH / this.natH);
    this.fitScale = Math.min(Math.max(rawFit, MIN_SCALE), 2.5);
    this.scale = this.fitScale;
    this.tx = (rect.width - this.natW * this.scale) / 2;
    this.ty = (rect.height - this.natH * this.scale) / 2;
    this._applyTransform();
  }

  setZoomCentered(targetScale) {
    const rect = this.stageEl.getBoundingClientRect();
    const clamped = Math.min(Math.max(targetScale, MIN_SCALE), MAX_SCALE);
    this.scale = clamped;
    this.tx = (rect.width - this.natW * this.scale) / 2;
    this.ty = (rect.height - this.natH * this.scale) / 2;
    this._applyTransform();
  }

  zoomBy(factor) {
    const rect = this.stageEl.getBoundingClientRect();
    this.zoomAtPoint(this.scale * factor, rect.width / 2, rect.height / 2);
  }

  zoomAtPoint(nextScale, cx, cy) {
    const clamped = Math.min(Math.max(nextScale, MIN_SCALE), MAX_SCALE);
    const ratio = clamped / this.scale;
    this.tx = cx - (cx - this.tx) * ratio;
    this.ty = cy - (cy - this.ty) * ratio;
    this.scale = clamped;
    this._applyTransform();
  }

  _applyTransform() {
    this.canvasEl.style.transform = `translate3d(${this.tx}px, ${this.ty}px, 0) scale(${this.scale})`;
    if (this.zoomLabelEl) {
      this.zoomLabelEl.setText(`${Math.round(this.scale * 100)}%`);
    }
  }
}

class MermaidLightboxSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName("Appearance").setHeading();
    new Setting(containerEl)
      .setName("Zinc theme for Mermaid diagrams")
      .setDesc(
        "Apply the built-in Zinc Light / Zinc Dark palette (ported from lukilabs/beautiful-mermaid) to inline and lightbox Mermaid diagrams."
      )
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.zincTheme).onChange(async (value) => {
          this.plugin.settings.zincTheme = value;
          await this.plugin.saveSettings();
          this.plugin.applyThemeClass();
        })
      );

    new Setting(containerEl).setName("Controls").setHeading();
    new Setting(containerEl)
      .setName("Opening the lightbox")
      .setDesc(
        "Click the top-left expand button on any Mermaid diagram, or double-click the diagram in Live Preview or Reading View."
      );
    new Setting(containerEl)
      .setName("Navigation")
      .setDesc(
        "Drag to pan, scroll or pinch to zoom toward the cursor, use + / − / 0 / 1 or arrow keys, and press Esc or click outside to close."
      );

    new Setting(containerEl).setName("About").setHeading();
    new Setting(containerEl)
      .setName("Mermaid View by Monomind")
      .setDesc(
        "Copyright \u00A9 2026 Monomind. Free software under the GNU General Public License, version 3, with no warranty. You may share and change it under that license. Copies and modified versions must keep this credit to Monomind."
      );
  }
}

class MermaidViewByMonomindPlugin extends Plugin {
  async onload() {
    await this.loadSettings();
    this.applyThemeClass();

    this._origViewBoxes = new WeakMap();
    this._activeModal = null;

    this.addSettingTab(new MermaidLightboxSettingTab(this.app, this));

    // Attach to diagrams rendered via MarkdownPostProcessor (Reading View & embeds)
    this.registerMarkdownPostProcessor((el) => {
      this._scanContainer(el);
    });

    // Attach to diagrams rendered dynamically in Live Preview (CodeMirror 6)
    this._observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node instanceof HTMLElement) {
            this._scanContainer(node);
          }
        }
      }
    });

    this._observer.observe(document.body, { childList: true, subtree: true });
    this.register(() => this._observer.disconnect());

    // Delegated double-click handler so listeners are cleaned up automatically on unload
    this.registerDomEvent(document, "dblclick", (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".mm-mlb-modal")) return;
      if (target.closest("button, a, .pele-zoom, .mermaid-toolbar")) return;
      const mermaidEl = target.closest(".mermaid");
      if (!mermaidEl) return;
      e.preventDefault();
      e.stopPropagation();
      this._openLightbox(mermaidEl);
    });

    // Enhance any Mermaid diagrams already mounted in open panes
    this._scanContainer(document.body);
  }

  onunload() {
    document.body.classList.remove("mm-mlb-theme-zinc");
    if (this._activeModal) {
      this._activeModal.close();
      this._activeModal = null;
    }
    document.querySelectorAll(".mm-mlb-expand-btn").forEach((btn) => btn.remove());
    document.querySelectorAll(".mm-mlb-enhanced").forEach((el) => {
      el.classList.remove("mm-mlb-enhanced");
    });
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  applyThemeClass() {
    document.body.classList.toggle("mm-mlb-theme-zinc", Boolean(this.settings.zincTheme));
  }

  _scanContainer(root) {
    if (!root || root.closest?.(".mm-mlb-modal")) return;

    if (root.matches?.(".mermaid")) {
      this._enhanceMermaid(root);
    }
    root.querySelectorAll?.(".mermaid").forEach((el) => {
      if (!el.closest(".mm-mlb-modal")) {
        this._enhanceMermaid(el);
      }
    });
  }

  _enhanceMermaid(mermaidEl) {
    if (mermaidEl.classList.contains("mm-mlb-enhanced")) return;
    const svg = mermaidEl.querySelector("svg");
    if (!svg) return;

    mermaidEl.classList.add("mm-mlb-enhanced");

    // Capture the pristine initial viewBox before any inline zoom mutates it
    const initialVb = svg.getAttribute("viewBox");
    if (initialVb) {
      this._origViewBoxes.set(svg, initialVb);
    }

    // Ensure relative positioning so the top-left expand button anchors cleanly
    if (getComputedStyle(mermaidEl).position === "static") {
      mermaidEl.style.position = "relative";
    }

    const expandBtn = document.createElement("button");
    expandBtn.type = "button";
    expandBtn.className = "mm-mlb-expand-btn clickable-icon";
    expandBtn.setAttribute("aria-label", "Open diagram in lightbox");
    expandBtn.setAttribute("title", "Open in lightbox (or double-click diagram)");
    setIcon(expandBtn, "maximize-2");

    expandBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this._openLightbox(mermaidEl);
    });

    mermaidEl.appendChild(expandBtn);
  }

  _openLightbox(mermaidEl) {
    const svg = mermaidEl.querySelector("svg");
    if (!svg) return;

    if (this._activeModal) {
      this._activeModal.close();
    }

    const cachedVb = this._origViewBoxes.get(svg) || null;
    const modal = new MermaidLightboxModal(this.app, svg, cachedVb);
    this._activeModal = modal;
    const origOnClose = modal.onClose.bind(modal);
    modal.onClose = () => {
      origOnClose();
      if (this._activeModal === modal) {
        this._activeModal = null;
      }
    };
    modal.open();
  }
}

module.exports = MermaidViewByMonomindPlugin;
