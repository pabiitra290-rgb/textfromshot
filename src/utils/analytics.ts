// Analytics Utility - Privacy-Focused Event Tracking
// Does NOT track: image content, extracted text, personal data

declare global {
  interface Window {
    gtag?: (command: string, ...args: any[]) => void;
  }
}

// Event Types (Privacy-Safe)
export type AnalyticsEvent =
  | 'page_view'
  | 'upload_started'
  | 'upload_completed'
  | 'ocr_started'
  | 'ocr_completed'
  | 'ocr_failed'
  | 'text_copied'
  | 'text_downloaded'
  | 'session_cleared'
  | 'feedback_submitted'
  | 'feedback_clicked'
  | 'error_shown';

export interface AnalyticsParams {
  event_category?: string;
  event_label?: string;
  value?: number;
  [key: string]: any;
}

// Track Custom Event
export const trackEvent = (
  eventName: AnalyticsEvent,
  params: AnalyticsParams = {}
): void => {
  if (typeof window !== 'undefined' && window.gtag) {
    window.gtag('event', eventName, {
      // Privacy: Don't send sensitive data
      event_category: params.event_category || 'engagement',
      event_label: params.event_label,
      value: params.value,
      // Non-personal metadata only
      device_type: getDeviceType(),
      browser: getBrowserName(),
    });
  }
};

// Track Page View
export const trackPageView = (path: string): void => {
  if (typeof window !== 'undefined' && window.gtag) {
    window.gtag('config', 'G-XXXXXXXXXX', {
      page_path: path,
      anonymize_ip: true,
    });
  }
};

// Helper: Get Device Type
const getDeviceType = (): string => {
  if (typeof window === 'undefined') return 'unknown';
  const ua = navigator.userAgent;
  if (/tablet/i.test(ua)) return 'tablet';
  if (/mobile/i.test(ua)) return 'mobile';
  return 'desktop';
};

// Helper: Get Browser Name
const getBrowserName = (): string => {
  if (typeof window === 'undefined') return 'unknown';
  const ua = navigator.userAgent;
  if (ua.includes('Chrome')) return 'Chrome';
  if (ua.includes('Firefox')) return 'Firefox';
  if (ua.includes('Safari')) return 'Safari';
  if (ua.includes('Edge')) return 'Edge';
  return 'Other';
};

// Track OCR Performance
export const trackOCRPerformance = (
  duration: number,
  imageSize: number,
  success: boolean
): void => {
  trackEvent(success ? 'ocr_completed' : 'ocr_failed', {
    event_category: 'performance',
    value: Math.round(duration),
    event_label: `size_${Math.round(imageSize / 1024)}kb`,
  });
};

// Track User Engagement
export const trackEngagement = (action: string): void => {
  trackEvent(action as AnalyticsEvent, {
    event_category: 'engagement',
  });
};
