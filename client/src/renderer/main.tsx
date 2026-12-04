import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// 皮肤样式挂在 `:root[data-workbench-skin="studio"]` 作用域下，必须在绘制前
// 把属性落到 <html> 上，否则首帧样式裸奔（与宿主 App 的 layout 阶段同理）。
document.documentElement.dataset.workbenchSkin = "studio";

import { App } from "./App";
import "./zaomeng.css";
import "./theme.css";
import "@laji/ui/styles.css";
import "@laji/ui/ui-styles.css";
import "@laji/ui/skins/studio/studio.css";
import "@laji/ui/skins/studio/studio-v8.css";
import "@laji/ui/skins/studio/studio-timeline.css";
import "@laji/ui/skins/studio/studio-agent.css";

const root = document.getElementById("root");
if (!root) {
  throw new Error("zaomeng renderer root element missing");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
