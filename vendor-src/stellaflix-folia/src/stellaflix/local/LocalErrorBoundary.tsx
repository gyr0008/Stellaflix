// 本地播放器 ErrorBoundary：捕获渲染与运行期异常，写诊断环形缓冲，给「重试 / 返回 Stellaflix / 导出诊断」。
// 对齐 vendor `CA`/`kA`/`OA`（bridge-peer-spec.md §7.3）：surface 变化且失败态时自动重试。
import React from 'react';
import i18n from '@/i18n/config';
import { getBridgeTransport } from './bridge/transport';
import { exportDiagnostics, recordDiagnostic } from './diagnostics';
import { LOCAL_PLAYER_I18N_NAMESPACE } from './localPlayerI18n';

/** vendor localPlayer 命名空间的文案（见 localPlayerI18n.ts）。必须显式给 ns：点号形式只在默认命名空间里找。 */
const lt = (key: string): string => i18n.t(key, { ns: LOCAL_PLAYER_I18N_NAMESPACE });

interface LocalErrorBoundaryProps {
    /** 形如 `${view}:${mode}`，用于诊断聚合。 */
    surface: string;
    /** 是否顺带监听 window error / unhandledrejection；默认开。 */
    captureRuntime?: boolean;
    root?: boolean;
    children: React.ReactNode;
}

interface LocalErrorBoundaryState {
    failed: boolean;
    attempt: number;
}

export default class LocalErrorBoundary extends React.Component<LocalErrorBoundaryProps, LocalErrorBoundaryState> {
    state: LocalErrorBoundaryState = { failed: false, attempt: 0 };

    private detachRuntime: (() => void) | null = null;

    static getDerivedStateFromError(): LocalErrorBoundaryState {
        return { failed: true, attempt: 0 };
    }

    componentDidMount() {
        if (this.props.captureRuntime === false) return;
        const onError = (event: ErrorEvent) => {
            recordDiagnostic({
                error: event.error ?? event.message,
                surface: this.props.surface,
                extraStack: event.filename
                    ? `${event.filename}:${event.lineno ?? 0}:${event.colno ?? 0}`
                    : undefined,
            });
        };
        const onRejection = (event: PromiseRejectionEvent) => {
            recordDiagnostic({ error: event.reason, surface: this.props.surface });
        };
        window.addEventListener('error', onError);
        window.addEventListener('unhandledrejection', onRejection);
        this.detachRuntime = () => {
            window.removeEventListener('error', onError);
            window.removeEventListener('unhandledrejection', onRejection);
        };
    }

    componentWillUnmount() {
        this.detachRuntime?.();
        this.detachRuntime = null;
    }

    componentDidCatch(error: unknown, info: React.ErrorInfo): void {
        recordDiagnostic({
            error,
            surface: this.props.surface,
            componentStack: info?.componentStack ?? null,
        });
        console.error('[Stellaflix] Local player render failed:', this.props.surface, error);
    }

    componentDidUpdate(previous: LocalErrorBoundaryProps): void {
        // surface 变化且仍处失败态：换面即自动重试（vendor 行为）。
        if (this.state.failed && previous.surface !== this.props.surface) {
            this.setState(state => ({ failed: false, attempt: state.attempt + 1 }));
        }
    }

    private retry = () => {
        this.setState(previous => ({ failed: false, attempt: previous.attempt + 1 }));
    };

    private backToStellaflix = () => {
        try {
            void getBridgeTransport().request('switchInterface', { mode: 'stellaflix' }).catch(() => undefined);
        } catch {
            // 未连接时忽略：宿主会把界面留在原地。
        }
    };

    private export = () => {
        exportDiagnostics();
    };

    render() {
        if (!this.state.failed) {
            // attempt 作 key：重试时强制整棵子树重挂，避免子组件内部缓存的旧状态。
            return <React.Fragment key={this.state.attempt}>{this.props.children}</React.Fragment>;
        }
        return (
            <div className="local-recovery local-recovery-root" role="alert" data-testid="local-recovery">
                <strong>{lt(this.props.root ? 'playerFailed' : 'effectFailed')}</strong>
                <span>{lt('recoveryHint')}</span>
                <div className="local-recovery-actions">
                    <button type="button" onClick={this.retry}>{lt('retrySurface')}</button>
                    <button type="button" onClick={this.backToStellaflix}>{lt('returnToStellaflix')}</button>
                    <button type="button" onClick={this.export}>{lt('exportDiagnostics')}</button>
                </div>
            </div>
        );
    }
}
