import { createRoot } from 'react-dom/client';
import App from './App';
import { installReadbackHook } from './proof/readbackMeter';
import { installProofDeskHook } from './proof/proofDesk';

// 暴露读回预算快照，供 800×640 Chromium 验收脚本逐次核对。
installReadbackHook();
// 暴露黑字/三色帧生命周期与加载台账，供本题 199 验收等待画面完整并计量资料/等待。
installProofDeskHook();

const container = document.getElementById('root');
if (!container) throw new Error('找不到 #root 挂载点');

createRoot(container).render(<App />);
