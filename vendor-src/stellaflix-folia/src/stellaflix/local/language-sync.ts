// 启动时把宿主的界面语言键同步到上游 i18n 的偏好键（仅在下游偏好缺省时）。
// TODO(i18n): vendor 有独立的 localPlayer 命名空间（zh-CN/en/zh-TW），本切片先用上游 i18n。
try {
    const UI_LANGUAGE_KEY = 'stellaflix-ui-language-v1';
    const saved = window.localStorage.getItem(UI_LANGUAGE_KEY);
    if ((saved === 'en' || saved === 'zh-CN') && !window.localStorage.getItem('folia_app_language')) {
        window.localStorage.setItem('folia_app_language', saved);
    }
} catch {
    // 存储不可用时忽略：i18n 回落系统语言。
}
