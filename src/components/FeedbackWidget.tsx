import React from 'react';
import { trackEvent } from '../utils/analytics';

// Google Form URL for feedback collection
const GOOGLE_FORM_URL = 'https://forms.gle/RX7Gdtq1NF4EuNk59';

export const FeedbackWidget: React.FC = () => {
  const handleFeedbackClick = () => {
    // Track feedback button click
    trackEvent('feedback_clicked', {
      event_category: 'feedback',
    });
    
    // Open Google Form in new tab
    window.open(GOOGLE_FORM_URL, '_blank');
  };

  return (
    <>
      {/* Feedback Button - Adjusted for mobile */}
      <button
        onClick={handleFeedbackClick}
        className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-40 bg-gradient-to-r from-blue-600 to-indigo-600 text-white px-4 py-2 sm:px-6 sm:py-3 rounded-full shadow-lg hover:shadow-xl transition-all duration-200 hover:scale-105 cursor-pointer flex items-center gap-2"
      >
        <svg className="w-4 h-4 sm:w-5 sm:h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z" />
        </svg>
        <span className="font-medium text-sm sm:inline">Feedback</span>
      </button>
    </>
  );
};
