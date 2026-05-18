import React, { useState, useCallback, useEffect, useRef } from 'react';
import { BrowserRouter as Router, Routes, Route, Link, useLocation } from 'react-router-dom';
import { createWorker, Worker } from 'tesseract.js';
import { FeedbackWidget } from './components/FeedbackWidget';

// Custom hook for SEO meta tags
const useSEO = (title: string, description: string, keywords: string) => {
  useEffect(() => {
    document.title = title;
    
    const metaDescription = document.querySelector('meta[name="description"]');
    if (metaDescription) {
      metaDescription.setAttribute('content', description);
    }
    
    const metaKeywords = document.querySelector('meta[name="keywords"]');
    if (metaKeywords) {
      metaKeywords.setAttribute('content', keywords);
    }
    
    const ogTitle = document.querySelector('meta[property="og:title"]');
    if (ogTitle) {
      ogTitle.setAttribute('content', title);
    }
    
    const ogDescription = document.querySelector('meta[property="og:description"]');
    if (ogDescription) {
      ogDescription.setAttribute('content', description);
    }
  }, [title, description, keywords]);
};

// Types
interface OCRState {
  isProcessing: boolean;
  progress: number;
  text: string;
  error: string | null;
  imagePreview: string | null;
  imageFile: File | null;
  hasProcessed: boolean;
}

interface SessionState {
  isActive: boolean;
  lastActivity: number;
  timerId: NodeJS.Timeout | null;
}

// Constants
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const SUPPORTED_FORMATS = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
const SESSION_TIMEOUT = 10 * 60 * 1000; // 10 minutes

// Image Preprocessing - improves OCR accuracy for code/technical text
const preprocessImage = (imageFile: File): Promise<Blob> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const reader = new FileReader();
    
    reader.onload = (e) => {
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        
        if (!ctx) {
          reject(new Error('Could not get canvas context'));
          return;
        }
        
        // Scale up image for better OCR accuracy (2x)
        const scale = 2;
        canvas.width = img.width * scale;
        canvas.height = img.height * scale;
        
        // Enable image smoothing for better quality when scaling
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        
        // Draw scaled image
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        
        // Get image data for pixel manipulation
        const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const data = imageData.data;
        
        // Apply aggressive preprocessing for code text
        for (let i = 0; i < data.length; i += 4) {
          // Grayscale conversion using luminance formula
          const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          
          // Apply stronger contrast enhancement (50% increase)
          const contrastFactor = 1.5;
          let enhanced = contrastFactor * (gray - 128) + 128;
          
          // Apply thresholding for sharper text edges
          // This makes text more black and background more white
          if (enhanced < 180) {
            enhanced = Math.max(0, enhanced - 20); // Darken text
          } else {
            enhanced = Math.min(255, enhanced + 30); // Lighten background
          }
          
          // Clamp values
          enhanced = Math.max(0, Math.min(255, enhanced));
          
          data[i] = enhanced;     // R
          data[i + 1] = enhanced; // G
          data[i + 2] = enhanced; // B
          // Alpha remains unchanged
        }
        
        // Put processed data back
        ctx.putImageData(imageData, 0, 0);
        
        // Apply additional sharpening pass
        const sharpenedData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const sharpened = sharpenedData.data;
        
        // Simple sharpening kernel approximation
        for (let y = 1; y < canvas.height - 1; y++) {
          for (let x = 1; x < canvas.width - 1; x++) {
            const idx = (y * canvas.width + x) * 4;
            
            // Get center and surrounding pixels
            const center = sharpened[idx];
            const top = sharpened[((y - 1) * canvas.width + x) * 4];
            const bottom = sharpened[((y + 1) * canvas.width + x) * 4];
            const left = sharpened[(y * canvas.width + (x - 1)) * 4];
            const right = sharpened[(y * canvas.width + (x + 1)) * 4];
            
            // Apply simple edge enhancement
            const edgeEnhanced = center + 0.3 * (center - (top + bottom + left + right) / 4);
            sharpened[idx] = Math.max(0, Math.min(255, edgeEnhanced));
            sharpened[idx + 1] = sharpened[idx];
            sharpened[idx + 2] = sharpened[idx];
          }
        }
        
        ctx.putImageData(sharpenedData, 0, 0);
        
        // Convert canvas to blob
        canvas.toBlob((blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('Failed to create blob'));
          }
        }, 'image/png');
      };
      
      img.onerror = () => reject(new Error('Failed to load image'));
      img.src = e.target?.result as string;
    };
    
    reader.onerror = () => reject(new Error('Failed to read file'));
    reader.readAsDataURL(imageFile);
  });
};

// Post-process OCR text to fix common errors and preserve formatting
const postProcessOCRText = (text: string): string => {
  let processed = text;
  
  // === PHASE 1: Fix critical character confusions ===
  const criticalFixes: [RegExp, string][] = [
    // Fix "1s" to "is" - VERY COMMON in Python code
    [/\.1snull\(\)/g, '.isnull()'],
    [/\.1sna\(\)/g, '.isna()'],
    [/\.1sempty\(\)/g, '.isempty()'],
    [/\.1sfinite\(\)/g, '.isfinite()'],
    [/\.1sinf\(\)/g, '.isinf()'],
    [/\.1snan\(\)/g, '.isnan()'],
    [/1snull/g, 'isnull'],
    [/1sna/g, 'isna'],
    [/1sfinite/g, 'isfinite'],
    [/1sinfinite/g, 'isinfinite'],
    
    // Fix "sun" to "sum" - VERY COMMON in pandas
    [/\bsun\(\)/g, 'sum()'],
    [/\.sun\(\)/g, '.sum()'],
    [/\.sum\(\)\.sun\(\)/g, '.sum().sum()'],
    
    // Fix "cl" or "c1" to "cl" (class)
    [/\bc1ass\b/g, 'class'],
    
    // Fix "0" to "[]" when it appears alone on a line (common OCR error)
    [/^\s*0\s*$/gm, '[]'],
    [/^\s*O\s*$/gm, '[]'],
    
    // Fix "l" or "I" at start of line followed by brackets
    [/^\s*[lI]\s*\[\s*\]\s*$/gm, '[]'],
    
    // === FIX Q to 0 - Q is often misread zero in columns ===
    [/\s+Q\s*$/gm, ' 0'],  // Q at end of line after spaces
    [/\tQ\s*$/gm, ' 0'],   // Q after tab
    [/^\s*Q\s*$/gm, '0'],  // Q alone on line
    
    // Fix inte4 to int64 (common OCR error with int64)
    [/inte4/g, 'int64'],
    [/inte/g, 'int'],
    
    // Fix common IP address OCR errors
    [/\b(\d+)\.(\d+)\.(\d+)\.(\d+)\b/g, '$1.$2.$3.$4'], // Normalize IP addresses
  ];
  
  criticalFixes.forEach(([pattern, replacement]) => {
    processed = processed.replace(pattern, replacement);
  });
  
  // === Fix 2: Fix function names - Add underscore after function name ===
  // Pattern: "def " followed by word, space, and "("
  // Example: "def generate (" → "def generate_("
  processed = processed.replace(/def (\w+) \(/g, 'def $1_(');
  
  // === Fix 3: Remove unwanted spaces in variable names ===
  // Pattern: word + underscore + space(s) + word
  // Example: "ascii_ letters" → "ascii_letters"
  processed = processed.replace(/(\w+)_(\s+)(\w+)/g, '$1$3');
  
  // === PHASE 2: Fix variable names with underscores ===
  // These patterns detect lost underscores in common variable naming patterns
  
  // Fix patterns like "demo_age5178" -> "demo_age_5_17" or similar
  // Look for word_age followed by digits that should be separated
  processed = processed.replace(/(\w+)_age(\d{1,2})(\d{1,2})(?!\d)/g, '$1_age$2_$3');
  
  // Fix patterns like "demo_age_17_8" -> "demo_age_17_" (remove trailing noise)
  processed = processed.replace(/_age_(\d+)_(\d)(?=\s|$)/g, '_age_$1_');
  
  // Fix common pandas/numpy variable patterns
  processed = processed.replace(/(\w+)_(df|DataFrame|Series|array)(\d+)/g, '$1_$2_$3');
  
  // === PHASE 3: Fix dtype and type annotations ===
  processed = processed.replace(/dtype:\s*(\w+)/g, 'dtype: $1');
  processed = processed.replace(/dtype:(\w+)/g, 'dtype: $1');
  
  // === PHASE 4: Preserve and fix column/table structure ===
  const lines = processed.split('\n');
  const processedLines: string[] = [];
  
  // Detect table-like structure with TWO columns
  // Pattern 1: word/identifier + whitespace + number/IP
  const tablePattern1 = /^([\w\-]+)\s+(\d+|0|-?\d+\.?\d*|\d+\.\d+\.\d+\.\d+)\s*$/;
  // Pattern 2: Two identifiers separated by whitespace (for general tables)
  const tablePattern2 = /^([\w\-]+)\s+([\w\-\.]+)\s*$/;
  
  const tableRows: { col1: string; col2: string }[] = [];
  let maxCol1Length = 0;
  
  // First pass: detect table structure
  lines.forEach((line) => {
    const match1 = line.match(tablePattern1);
    const match2 = line.match(tablePattern2);
    
    if (match1 && match1[1].length < 50) {
      tableRows.push({ col1: match1[1], col2: match1[2] });
      maxCol1Length = Math.max(maxCol1Length, match1[1].length);
    } else if (match2 && match2[1].length < 50 && match2[2].length < 50) {
      // Check if this looks like a table row (not just random text)
      // IP addresses, numbers, or structured data in second column
      if (/^(\d+\.){3}\d+$/.test(match2[2]) || /^\d+$/.test(match2[2])) {
        tableRows.push({ col1: match2[1], col2: match2[2] });
        maxCol1Length = Math.max(maxCol1Length, match2[1].length);
      }
    }
  });
  
  // If we detected table structure (3+ rows with 2 columns), format it
  if (tableRows.length >= 2) {
    const padding = maxCol1Length + 4; // Add 4 spaces for readability
    
    lines.forEach((line) => {
      const match1 = line.match(tablePattern1);
      const match2 = line.match(tablePattern2);
      
      if (match1 && match1[1].length < 50) {
        // Format with consistent padding (tabular format)
        const formattedLine = `${match1[1].padEnd(padding, ' ')}${match1[2]}`;
        processedLines.push(formattedLine);
      } else if (match2 && match2[1].length < 50 && match2[2].length < 50) {
        if (/^(\d+\.){3}\d+$/.test(match2[2]) || /^\d+$/.test(match2[2])) {
          const formattedLine = `${match2[1].padEnd(padding, ' ')}${match2[2]}`;
          processedLines.push(formattedLine);
        } else {
          processedLines.push(line);
        }
      } else {
        processedLines.push(line);
      }
    });
  } else {
    // No table structure detected, process normally
    lines.forEach(line => {
      let processedLine = line;
      
      // Fix underscore loss in variable names
      processedLine = processedLine.replace(/(\w)_(\d)(\d)(?=\s|$)/g, '$1_$2_$3');
      
      // Clean up excessive spaces but preserve some structure
      processedLine = processedLine.replace(/\s{15,}/g, '                 ');
      
      processedLines.push(processedLine);
    });
  }
  
  processed = processedLines.join('\n');
  
  // === PHASE 5: Clean up while preserving structure ===
  // Remove excessive blank lines (more than 2 consecutive)
  processed = processed.replace(/\n{3,}/g, '\n\n');
  
  // Fix 1: Keep indentation - Only trim RIGHT side (trailing), preserve LEFT side (indentation)
  processed = processed.split('\n').map(line => line.trimEnd()).join('\n');
  
  // Remove leading/trailing blank lines (but keep internal structure)
  processed = processed.trim();
  
  return processed;
};

// SEO Pages Data
const seoPagesData: Record<string, { title: string; description: string; keywords: string; h1: string }> = {
  '/screenshot-to-text': {
    title: 'Screenshot to Text - Convert Screenshots to Editable Text | TextFromShot',
    description: 'Convert screenshots to editable text instantly. Free online OCR tool that extracts text from screenshots with no signup required.',
    keywords: 'screenshot to text, convert screenshot, screenshot OCR, extract text from screenshot',
    h1: 'Screenshot to Text Converter'
  },
  '/image-to-text': {
    title: 'Image to Text - Extract Text from Images Online | TextFromShot',
    description: 'Extract text from images instantly. Free online image to text converter using advanced OCR technology. No signup required.',
    keywords: 'image to text, photo to text, image OCR, extract text from photo',
    h1: 'Image to Text Converter'
  },
  '/ocr-online': {
    title: 'Online OCR - Free Text Recognition Tool | TextFromShot',
    description: 'Free online OCR tool for text recognition. Convert images to text instantly in your browser. Privacy-focused, no signup required.',
    keywords: 'OCR online, online OCR, text recognition, OCR tool free',
    h1: 'Online OCR Tool'
  },
  '/png-to-text': {
    title: 'PNG to Text - Convert PNG Images to Text | TextFromShot',
    description: 'Convert PNG images to editable text. Free PNG to text converter with instant OCR processing. No software installation needed.',
    keywords: 'PNG to text, convert PNG, PNG OCR, PNG image to text',
    h1: 'PNG to Text Converter'
  },
  '/jpg-to-text': {
    title: 'JPG to Text - Convert JPG Images to Text | TextFromShot',
    description: 'Convert JPG images to editable text. Free JPG to text converter with fast OCR processing. Works on all devices.',
    keywords: 'JPG to text, convert JPG, JPG OCR, JPEG to text',
    h1: 'JPG to Text Converter'
  },
  '/extract-text-from-image': {
    title: 'Extract Text from Image - Free Online Tool | TextFromShot',
    description: 'Extract text from any image instantly. Free online tool for text extraction from images. Privacy-focused, runs in your browser.',
    keywords: 'extract text from image, image text extraction, photo text extractor',
    h1: 'Extract Text from Image'
  }
};

// Header Component
const Header: React.FC = () => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  return (
    <header className="w-full py-3 sm:py-4 px-4 sm:px-6 border-b border-gray-200 bg-white sticky top-0 z-50">
      <div className="max-w-6xl mx-auto flex items-center justify-between">
        <Link to="/" className="flex items-center gap-2">
          <svg className="w-7 h-7 sm:w-8 sm:h-8 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          <span className="text-lg sm:text-xl font-bold text-gray-900">TextFromShot</span>
        </Link>
        
        {/* Desktop Navigation */}
        <nav className="hidden md:flex items-center gap-6">
          <Link to="/about" className="text-gray-600 hover:text-gray-900 transition-colors text-sm">About</Link>
          <Link to="/privacy" className="text-gray-600 hover:text-gray-900 transition-colors text-sm">Privacy</Link>
          <Link to="/contact" className="text-gray-600 hover:text-gray-900 transition-colors text-sm">Contact</Link>
        </nav>
        
        {/* Mobile Menu Button */}
        <button
          className="md:hidden p-2 text-gray-600 hover:text-gray-900"
          onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
          aria-label="Toggle menu"
        >
          {mobileMenuOpen ? (
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          ) : (
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          )}
        </button>
      </div>
      
      {/* Mobile Menu */}
      {mobileMenuOpen && (
        <nav className="md:hidden mt-3 pb-3 flex flex-col gap-3 border-t border-gray-100 pt-3">
          <Link to="/about" className="text-gray-600 hover:text-gray-900 transition-colors py-2" onClick={() => setMobileMenuOpen(false)}>About</Link>
          <Link to="/privacy" className="text-gray-600 hover:text-gray-900 transition-colors py-2" onClick={() => setMobileMenuOpen(false)}>Privacy</Link>
          <Link to="/contact" className="text-gray-600 hover:text-gray-900 transition-colors py-2" onClick={() => setMobileMenuOpen(false)}>Contact</Link>
        </nav>
      )}
    </header>
  );
};

// Footer Component
const Footer: React.FC = () => {
  return (
    <footer className="w-full py-8 px-6 border-t border-gray-200 bg-white mt-auto">
      <div className="max-w-6xl mx-auto">
        <div className="flex flex-col md:flex-row justify-between items-center gap-4">
          <div className="flex items-center gap-2">
            <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            <span className="text-lg font-semibold text-gray-900">TextFromShot</span>
          </div>
          <div className="flex items-center gap-6 text-sm">
            <Link to="/privacy" className="text-gray-600 hover:text-gray-900 transition-colors">Privacy Policy</Link>
            <Link to="/terms" className="text-gray-600 hover:text-gray-900 transition-colors">Terms</Link>
            <Link to="/contact" className="text-gray-600 hover:text-gray-900 transition-colors">Contact</Link>
            <Link to="/about" className="text-gray-600 hover:text-gray-900 transition-colors">About</Link>
          </div>
        </div>
        <div className="mt-6 text-center text-sm text-gray-500">
          © {new Date().getFullYear()} TextFromShot. All rights reserved.
        </div>
      </div>
    </footer>
  );
};

// Privacy Notice Component - Interactive & Trust-Building
const PrivacyNotice: React.FC = () => {
  const [expandedFeature, setExpandedFeature] = useState<number | null>(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setIsVisible(true), 200);
    return () => clearTimeout(timer);
  }, []);

  const privacyFeatures = [
    {
      icon: '🔒',
      title: 'No Signup Required',
      short: 'No signup required',
      description: 'Start using TextFromShot immediately. No email, no password, no account creation. Your privacy is protected from the moment you arrive.',
      color: 'blue'
    },
    {
      icon: '⚡',
      title: '100% Browser-Based Processing',
      short: 'OCR runs locally in your browser',
      description: 'All processing happens directly in your browser. Your images never leave your device and are never sent to any external server.',
      color: 'green'
    },
    {
      icon: '🗑',
      title: 'Automatic Data Deletion',
      short: 'Files auto-delete after 10 minutes',
      description: 'Your uploaded images and extracted text are automatically deleted after 10 minutes of inactivity, or immediately when you close the page.',
      color: 'purple'
    },
    {
      icon: '🛡',
      title: 'No Data Storage',
      short: 'Your data is never stored',
      description: 'Your files and extracted text remain completely private. Nothing is saved, logged, or tracked. Your data exists only on your device.',
      color: 'green'
    }
  ];

  const colorClasses = {
    blue: { bg: 'bg-blue-50', border: 'border-blue-200', icon: 'text-blue-600', hover: 'hover:bg-blue-100' },
    green: { bg: 'bg-green-50', border: 'border-green-200', icon: 'text-green-600', hover: 'hover:bg-green-100' },
    purple: { bg: 'bg-purple-50', border: 'border-purple-200', icon: 'text-purple-600', hover: 'hover:bg-purple-100' },
    orange: { bg: 'bg-orange-50', border: 'border-orange-200', icon: 'text-orange-600', hover: 'hover:bg-orange-100' }
  };

  return (
    <div 
      className={`mt-6 sm:mt-8 transition-all duration-500 ${isVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-4'}`}
    >
      <div className="max-w-4xl mx-auto px-4 sm:px-0">
        {/* Main Privacy Banner */}
        <div className="bg-gradient-to-r from-blue-50 to-indigo-50 rounded-xl border border-blue-200 p-4 sm:p-6 mb-4">
          <div className="flex items-start sm:items-center gap-3 mb-4">
            <div className="w-10 h-10 bg-green-600 rounded-full flex items-center justify-center flex-shrink-0 shield-badge">
              <svg className="w-6 h-6 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
              </svg>
            </div>
            <div>
              <h3 className="text-base sm:text-lg font-bold text-gray-900">Your Privacy Matters</h3>
              <p className="text-xs sm:text-sm text-gray-600">Built with privacy-first principles</p>
            </div>
          </div>
          
          {/* Quick Privacy Points - Stack on mobile, grid on desktop */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {privacyFeatures.map((feature, index) => (
              <button
                key={index}
                onClick={() => setExpandedFeature(expandedFeature === index ? null : index)}
                className={`flex items-center gap-3 p-3 sm:p-4 rounded-xl border transition-all duration-200 text-left cursor-pointer privacy-card w-full ${
                  expandedFeature === index 
                    ? `${colorClasses[feature.color as keyof typeof colorClasses].bg} ${colorClasses[feature.color as keyof typeof colorClasses].border} shadow-md scale-[1.02]`
                    : 'bg-white border-gray-200 hover:border-blue-300 hover:shadow-md hover:bg-gray-50'
                }`}
              >
                <span className="text-xl sm:text-2xl flex-shrink-0">{feature.icon}</span>
                <div className="flex-1 min-w-0 text-left">
                  <p className="font-semibold text-gray-900 text-xs sm:text-sm truncate">{feature.title}</p>
                  <p className="text-xs text-gray-500 truncate hidden sm:block">{feature.short}</p>
                </div>
                <svg 
                  className={`w-5 h-5 text-gray-400 transition-all duration-200 flex-shrink-0 ${expandedFeature === index ? 'rotate-180 text-blue-600' : 'group-hover:text-blue-500'}`}
                  fill="none" 
                  stroke="currentColor" 
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>
            ))}
          </div>
          
          {/* Expanded Details */}
          {expandedFeature !== null && (
            <div className="mt-4 p-4 bg-white rounded-lg border border-gray-200 animate-fadeIn">
              <div className="flex items-start gap-3">
                <span className="text-2xl sm:text-3xl flex-shrink-0">{privacyFeatures[expandedFeature].icon}</span>
                <div>
                  <h4 className="font-semibold text-gray-900 mb-2 text-sm sm:text-base">
                    {privacyFeatures[expandedFeature].title}
                  </h4>
                  <p className="text-xs sm:text-sm text-gray-600 leading-relaxed">
                    {privacyFeatures[expandedFeature].description}
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>
        
        {/* Trust Badges - Stack on mobile */}
        <div className="flex flex-wrap justify-center gap-4 sm:gap-6 text-xs text-gray-500 px-4">
          <div className="flex items-center gap-2">
            <svg className="w-4 h-4 sm:w-5 sm:h-5 text-green-600" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
            </svg>
            <span className="font-medium">HTTPS Encrypted</span>
          </div>
          <div className="flex items-center gap-2">
            <svg className="w-4 h-4 sm:w-5 sm:h-5 text-green-600" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
            </svg>
            <span className="font-medium">Open Source OCR</span>
          </div>
        </div>
      </div>
    </div>
  );
};

// Upload Area Component
interface UploadAreaProps {
  onFileSelect: (file: File) => void;
  isProcessing: boolean;
}

const UploadArea: React.FC<UploadAreaProps> = ({ onFileSelect, isProcessing }) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const validateFile = (file: File): string | null => {
    if (!SUPPORTED_FORMATS.includes(file.type)) {
      return 'Unsupported file format. Please upload PNG, JPG, or WEBP images.';
    }
    if (file.size > MAX_FILE_SIZE) {
      return 'File too large. Maximum file size is 10MB.';
    }
    return null;
  };

  const handleFile = useCallback((file: File) => {
    const error = validateFile(file);
    if (error) {
      alert(error);
      return;
    }
    onFileSelect(file);
  }, [onFileSelect]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (!isProcessing) {
      setIsDragOver(true);
    }
  }, [isProcessing]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (isProcessing) return;
    
    const files = e.dataTransfer.files;
    if (files.length > 0) {
      handleFile(files[0]);
    }
  }, [handleFile, isProcessing]);

  const handleCameraClick = useCallback(() => {
    if (!isProcessing && cameraInputRef.current) {
      cameraInputRef.current.click();
    }
  }, [isProcessing]);

  const handleGalleryClick = useCallback(() => {
    if (!isProcessing && galleryInputRef.current) {
      galleryInputRef.current.click();
    }
  }, [isProcessing]);

  const handleFileInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) {
      handleFile(files[0]);
    }
    // Reset all file inputs
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (cameraInputRef.current) {
      cameraInputRef.current.value = '';
    }
    if (galleryInputRef.current) {
      galleryInputRef.current.value = '';
    }
  }, [handleFile]);

  // Handle paste event
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      if (isProcessing) return;
      
      const items = e.clipboardData?.items;
      if (!items) return;

      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
          const file = items[i].getAsFile();
          if (file) {
            handleFile(file);
            break;
          }
        }
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [handleFile, isProcessing]);

  return (
    <>
      {/* Upload Box - Desktop Only (clickable) */}
      <div
        className={`relative w-full max-w-2xl mx-auto border-2 border-dashed rounded-2xl p-6 sm:p-10 text-center transition-all duration-300 cursor-pointer privacy-card hidden sm:block ${
          isDragOver
            ? 'border-blue-500 bg-gradient-to-br from-blue-50 to-indigo-50 shadow-lg scale-[1.02]'
            : 'border-gray-300 hover:border-blue-400 hover:bg-gradient-to-br hover:from-gray-50 hover:to-blue-50 hover:shadow-md'
        } ${isProcessing ? 'opacity-50 cursor-not-allowed' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={handleGalleryClick}
      >
        {/* Desktop file input */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
          capture="environment"
          onChange={handleFileInputChange}
          className="hidden"
          disabled={isProcessing}
        />
        
        <div className="flex flex-col items-center gap-5">
          <div className={`w-20 h-20 rounded-2xl flex items-center justify-center transition-all duration-300 ${
            isDragOver 
              ? 'bg-gradient-to-br from-blue-500 to-indigo-600 shadow-lg scale-110' 
              : 'bg-gradient-to-br from-gray-100 to-gray-200 hover:from-blue-100 hover:to-indigo-100 hover:scale-105'
          }`}>
            <svg className={`w-10 h-10 transition-colors duration-300 ${
              isDragOver ? 'text-white' : 'text-gray-400 hover:text-blue-600'
            }`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
          </div>
          
          <div>
            <p className="text-xl font-semibold text-gray-900">
              {isDragOver ? 'Drop your image here' : 'Drag & drop your screenshot'}
            </p>
            <p className="text-sm text-gray-500 mt-2">
              or <span className="text-blue-600 font-medium hover:underline">click to upload</span>, or paste with <span className="font-mono bg-gray-100 px-1 rounded">Ctrl+V</span>
            </p>
            <p className="text-xs text-gray-400 mt-3">
              💡 Tip: Pasting is the fastest method!
            </p>
          </div>
          
          <div className="flex flex-wrap justify-center items-center gap-3">
            <span className="px-3 py-1.5 bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-lg text-xs font-medium text-blue-700">PNG</span>
            <span className="px-3 py-1.5 bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-lg text-xs font-medium text-blue-700">JPG</span>
            <span className="px-3 py-1.5 bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-lg text-xs font-medium text-blue-700">WEBP</span>
            <span className="text-xs text-gray-400">• Max 10MB</span>
          </div>
        </div>
      </div>

      {/* Mobile Upload Box - Non-clickable (visual only) */}
      <div
        className={`relative w-full max-w-2xl mx-auto border-2 border-dashed rounded-2xl p-6 text-center sm:hidden ${
          isDragOver
            ? 'border-blue-500 bg-gradient-to-br from-blue-50 to-indigo-50'
            : 'border-gray-300 bg-white'
        } ${isProcessing ? 'opacity-50' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div className="flex flex-col items-center gap-4">
          <div className={`w-16 h-16 rounded-2xl flex items-center justify-center ${
            isDragOver 
              ? 'bg-gradient-to-br from-blue-500 to-indigo-600' 
              : 'bg-gradient-to-br from-gray-100 to-gray-200'
          }`}>
            <svg className={`w-8 h-8 ${
              isDragOver ? 'text-white' : 'text-gray-400'
            }`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
          </div>
          
          <div>
            <p className="text-lg font-semibold text-gray-900">
              {isDragOver ? 'Drop your image here' : 'Upload your screenshot'}
            </p>
            <p className="text-xs text-gray-500 mt-2">
              Use the buttons below to upload
            </p>
          </div>
        </div>
      </div>

      {/* Mobile: Two separate buttons (OUTSIDE upload box) */}
      <div className="sm:hidden w-full max-w-2xl mx-auto mt-4 flex flex-col gap-3 px-4">
        <button
          onClick={handleCameraClick}
          disabled={isProcessing}
          className="w-full py-3 px-4 bg-gradient-to-r from-green-500 to-emerald-600 text-white rounded-xl hover:from-green-600 hover:to-emerald-700 transition-all duration-200 font-medium disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center gap-2 shadow-md"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 13a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          Take Photo
        </button>
        <button
          onClick={handleGalleryClick}
          disabled={isProcessing}
          className="w-full py-3 px-4 bg-gradient-to-r from-blue-500 to-indigo-600 text-white rounded-xl hover:from-blue-600 hover:to-indigo-700 transition-all duration-200 font-medium disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center gap-2 shadow-md"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          Choose from Gallery
        </button>
      </div>

      {/* Mobile file inputs (hidden) */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileInputChange}
        className="hidden"
        disabled={isProcessing}
      />
      
      <input
        ref={galleryInputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
        onChange={handleFileInputChange}
        className="hidden"
        disabled={isProcessing}
      />
    </>
  );
};

// Preview Section Component (shown after upload, before processing)
interface PreviewSectionProps {
  imagePreview: string;
  onProcess: () => void;
  onUploadAnother: () => void;
  isProcessing: boolean;
}

const PreviewSection: React.FC<PreviewSectionProps> = ({
  imagePreview,
  onProcess,
  onUploadAnother,
  isProcessing
}) => {
  return (
    <div className="w-full max-w-4xl mx-auto mt-6 sm:mt-8 px-4 sm:px-0">
      <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-6">
        <div className="flex flex-col gap-4 sm:gap-6">
          {/* Image Preview */}
          <div className="w-full">
            <h3 className="text-sm font-medium text-gray-700 mb-3">Image Preview</h3>
            <img
              src={imagePreview}
              alt="Uploaded screenshot preview"
              className="w-full h-auto rounded-lg border border-gray-100"
            />
          </div>
          
          {/* Action Panel */}
          <div className="w-full flex flex-col gap-3">
            <h3 className="text-sm font-medium text-gray-700">Ready to Process</h3>
            <p className="text-sm text-gray-500 mb-2">
              Click the button below to extract text from this image.
            </p>
            <button
              onClick={onProcess}
              disabled={isProcessing}
              className="w-full py-3 px-4 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-xl hover:from-blue-700 hover:to-indigo-700 transition-all duration-200 font-medium disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center gap-2 shadow-md hover:shadow-lg hover:scale-[1.02] active:scale-[0.98]"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
              </svg>
              Process Image
            </button>
            <button
              onClick={onUploadAnother}
              disabled={isProcessing}
              className="w-full py-3 px-4 bg-gradient-to-r from-gray-100 to-gray-200 text-gray-700 rounded-xl hover:from-gray-200 hover:to-gray-300 transition-all duration-200 font-medium disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shadow-md hover:shadow-lg hover:scale-[1.02] active:scale-[0.98]"
            >
              Upload Another
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// Result Section Component
interface ResultSectionProps {
  ocrState: OCRState;
  sessionState: SessionState;
  onCopy: () => void;
  onDownload: () => void;
  onClear: () => void;
  onUploadAnother: () => void;
  onTextChange: (text: string) => void;
  timeRemaining: number;
}

const ResultSection: React.FC<ResultSectionProps> = ({
  ocrState,
  sessionState,
  onCopy,
  onDownload,
  onClear,
  onUploadAnother,
  onTextChange,
  timeRemaining
}) => {
  const formatTime = (ms: number) => {
    const minutes = Math.floor(ms / 60000);
    const seconds = Math.floor((ms % 60000) / 1000);
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  };

  return (
    <div className="w-full max-w-6xl mx-auto mt-6 sm:mt-8 px-4 sm:px-0">
      <div className="grid md:grid-cols-2 gap-4 sm:gap-6">
        {/* Image Preview */}
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <h3 className="text-sm font-medium text-gray-700 mb-3">Original Image</h3>
          {ocrState.imagePreview && (
            <img
              src={ocrState.imagePreview}
              alt="Uploaded screenshot"
              className="w-full h-auto rounded-lg border border-gray-100"
            />
          )}
        </div>

        {/* Extracted Text */}
        <div className="bg-white rounded-xl border border-gray-200 p-4 flex flex-col">
          <div className="flex items-center justify-between mb-3 gap-2">
            <h3 className="text-sm font-medium text-gray-700">Extracted Text</h3>
            {ocrState.text && sessionState.isActive && (
              <span className="text-xs text-gray-500 whitespace-nowrap">
                Auto-clears in {formatTime(timeRemaining)}
              </span>
            )}
          </div>
          <textarea
            value={ocrState.text}
            onChange={(e) => onTextChange(e.target.value)}
            placeholder="Extracted text will appear here..."
            className="flex-1 w-full min-h-[250px] sm:min-h-[300px] p-3 border border-gray-200 rounded-lg resize-none text-gray-900 text-xs sm:text-sm font-mono leading-snug focus:border-blue-500 focus:ring-1 focus:ring-blue-500"
            style={{ 
              whiteSpace: 'pre', 
              wordBreak: 'keep-all',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
              letterSpacing: '-0.02em'
            }}
          />
          
          {/* Action Buttons - Stack on mobile */}
          {ocrState.text && (
            <div className="flex flex-wrap gap-2 sm:gap-3 mt-4">
              <button
                onClick={onCopy}
                className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-xl hover:from-blue-700 hover:to-indigo-700 transition-all duration-200 text-xs sm:text-sm font-medium cursor-pointer shadow-md hover:shadow-lg hover:scale-105 active:scale-95 min-w-[120px]"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                </svg>
                <span className="hidden sm:inline">Copy Text</span>
                <span className="sm:hidden">Copy</span>
              </button>
              <button
                onClick={onDownload}
                className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 bg-gradient-to-r from-gray-100 to-gray-200 text-gray-700 rounded-xl hover:from-gray-200 hover:to-gray-300 transition-all duration-200 text-xs sm:text-sm font-medium cursor-pointer shadow-md hover:shadow-lg hover:scale-105 active:scale-95 min-w-[120px]"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                <span className="hidden sm:inline">Download</span>
                <span className="sm:hidden">TXT</span>
              </button>
              <button
                onClick={onClear}
                className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 bg-gradient-to-r from-red-50 to-red-100 text-red-600 rounded-xl hover:from-red-100 hover:to-red-200 transition-all duration-200 text-xs sm:text-sm font-medium cursor-pointer shadow-md hover:shadow-lg hover:scale-105 active:scale-95 min-w-[120px]"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
                Clear
              </button>
              <button
                onClick={onUploadAnother}
                className="flex-1 sm:flex-none flex items-center justify-center gap-2 px-4 sm:px-5 py-2 sm:py-2.5 bg-gradient-to-r from-green-50 to-green-100 text-green-600 rounded-xl hover:from-green-100 hover:to-green-200 transition-all duration-200 text-xs sm:text-sm font-medium cursor-pointer shadow-md hover:shadow-lg hover:scale-105 active:scale-95 min-w-[120px]"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                <span className="hidden sm:inline">Upload Another</span>
                <span className="sm:hidden">New</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

// Processing State Component
interface ProcessingStateProps {
  progress: number;
}

const ProcessingState: React.FC<ProcessingStateProps> = ({ progress }) => {
  return (
    <div className="w-full max-w-md mx-auto mt-8">
      <div className="bg-white rounded-xl border border-gray-200 p-6 text-center">
        <div className="w-12 h-12 mx-auto mb-4 relative">
          <div className="absolute inset-0 border-4 border-gray-200 rounded-full"></div>
          <div
            className="absolute inset-0 border-4 border-blue-600 rounded-full border-t-transparent animate-spin"
            style={{ animationDuration: '1s' }}
          ></div>
        </div>
        <h3 className="text-lg font-medium text-gray-900 mb-2">Processing Image...</h3>
        <p className="text-sm text-gray-500 mb-4">Extracting text from your screenshot</p>
        <div className="w-full bg-gray-200 rounded-full h-2 overflow-hidden">
          <div
            className="bg-blue-600 h-2 rounded-full transition-all duration-300"
            style={{ width: `${progress}%` }}
          ></div>
        </div>
        <p className="text-xs text-gray-400 mt-2">{Math.round(progress)}% complete</p>
      </div>
    </div>
  );
};

// Main OCR Tool Component
const OCRTool: React.FC = () => {
  const [ocrState, setOcrState] = useState<OCRState>({
    isProcessing: false,
    progress: 0,
    text: '',
    error: null,
    imagePreview: null,
    imageFile: null,
    hasProcessed: false
  });

  const [sessionState, setSessionState] = useState<SessionState>({
    isActive: false,
    lastActivity: 0,
    timerId: null
  });

  const [timeRemaining, setTimeRemaining] = useState(SESSION_TIMEOUT);
  const workerRef = useRef<Worker | null>(null);
  const lastActivityRef = useRef<number>(0);
  const timerIdRef = useRef<NodeJS.Timeout | null>(null);

  // Clear session data
  const clearSession = useCallback(() => {
    // Clear existing timer
    if (timerIdRef.current) {
      clearTimeout(timerIdRef.current);
      timerIdRef.current = null;
    }
    
    setOcrState({
      isProcessing: false,
      progress: 0,
      text: '',
      error: null,
      imagePreview: null,
      imageFile: null,
      hasProcessed: false
    });
    
    setSessionState({
      isActive: false,
      lastActivity: 0,
      timerId: null
    });
    
    setTimeRemaining(SESSION_TIMEOUT);
    lastActivityRef.current = 0;
    
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
  }, []);

  // Start session timer (only called after OCR completes successfully)
  const startSessionTimer = useCallback(() => {
    // Clear any existing timer first
    if (timerIdRef.current) {
      clearTimeout(timerIdRef.current);
    }
    
    // Set last activity time
    const startTime = Date.now();
    lastActivityRef.current = startTime;
    
    setSessionState(prev => ({ ...prev, isActive: true, lastActivity: startTime }));
    
    // Update timer every second
    const updateTimer = () => {
      const now = Date.now();
      const elapsed = now - lastActivityRef.current;
      const remaining = Math.max(0, SESSION_TIMEOUT - elapsed);
      
      setTimeRemaining(remaining);
      
      if (remaining <= 0) {
        clearSession();
        return;
      }
      
      timerIdRef.current = setTimeout(updateTimer, 1000);
    };
    
    timerIdRef.current = setTimeout(updateTimer, 1000);
  }, [clearSession]);

  // Update last activity
  const updateActivity = useCallback(() => {
    if (sessionState.isActive) {
      lastActivityRef.current = Date.now();
      setSessionState(prev => ({ ...prev, lastActivity: lastActivityRef.current }));
    }
  }, [sessionState.isActive]);

  // Handle activity updates
  useEffect(() => {
    if (sessionState.isActive) {
      const handleActivity = () => updateActivity();
      window.addEventListener('mousemove', handleActivity);
      window.addEventListener('keydown', handleActivity);
      window.addEventListener('click', handleActivity);
      
      return () => {
        window.removeEventListener('mousemove', handleActivity);
        window.removeEventListener('keydown', handleActivity);
        window.removeEventListener('click', handleActivity);
      };
    }
  }, [sessionState.isActive, updateActivity]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (timerIdRef.current) {
        clearTimeout(timerIdRef.current);
      }
      if (workerRef.current) {
        workerRef.current.terminate();
      }
    };
  }, []);

  // Compress image for mobile preview (reduces memory usage)
  const compressImageForPreview = (file: File, maxWidth: number = 800): Promise<string> => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement('canvas');
          let width = img.width;
          let height = img.height;
          
          // Resize if larger than maxWidth
          if (width > maxWidth) {
            height = (height * maxWidth) / width;
            width = maxWidth;
          }
          
          canvas.width = width;
          canvas.height = height;
          
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height);
            // Compress to 80% quality for mobile
            const compressed = canvas.toDataURL('image/jpeg', 0.8);
            resolve(compressed);
          } else {
            resolve(e.target?.result as string);
          }
        };
        img.src = e.target?.result as string;
      };
      reader.readAsDataURL(file);
    });
  };

  // Handle file selection - ONLY show preview, do NOT start OCR
  const handleFileSelect = useCallback(async (file: File) => {
    // Check if mobile device
    const isMobile = window.innerWidth < 768;
    
    // Create image preview (compressed for mobile)
    const reader = new FileReader();
    reader.onload = async (e) => {
      let previewUrl = e.target?.result as string;
      
      // Compress preview on mobile to reduce memory usage
      if (isMobile && file.size > 500000) { // Only compress if > 500KB
        previewUrl = await compressImageForPreview(file, 800);
      }
      
      setOcrState(prev => ({
        ...prev,
        imagePreview: previewUrl,
        imageFile: file,
        isProcessing: false, // NOT processing yet
        progress: 0,
        error: null,
        text: '',
        hasProcessed: false // Reset processed state
      }));
    };
    reader.readAsDataURL(file);
  }, []);

  // Process OCR - called ONLY when user clicks "Process Image"
  const processOCR = useCallback(async () => {
    if (!ocrState.imageFile) return;
    
    setOcrState(prev => ({ ...prev, isProcessing: true, error: null }));
    
    try {
      // Preprocess image for better OCR accuracy
      const preprocessedBlob = await preprocessImage(ocrState.imageFile);
      
      // Lazy load Tesseract worker with optimized settings for code/technical text
      if (!workerRef.current) {
        workerRef.current = await createWorker('eng', 1, {
          logger: (m: any) => {
            if (m.status === 'recognizing text') {
              setOcrState(prev => ({ ...prev, progress: m.progress * 100 }));
            }
          }
        });
      }

      const worker = workerRef.current;
      
      // Set parameters optimized for code and technical text
      // PSM 6 = Assume a single uniform block of text (best for code/dataframes)
      await worker.setParameters({
        tessedit_pageseg_mode: '6' as any, // Uniform block of text
        tessedit_char_whitelist: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_().,;:[]{}<>=+-*/&|!@#$%^~`\'"\\/?\n\t ',
        preserve_interword_spaces: '1', // Preserve spaces between words
        user_defined_dpi: '300', // Higher DPI for better accuracy
        load_system_dawg: '0', // Don't use system dictionary (better for code)
        load_freq_dawg: '0', // Don't use frequency dictionary
        language_model_penalty_non_dict_word: '0', // Don't penalize non-dictionary words
        language_model_penalty_non_freq_dict_word: '0', // Don't penalize uncommon words
      });
      
      // Perform OCR on preprocessed image
      const { data: { text } } = await worker.recognize(preprocessedBlob);

      // Post-process text to fix common OCR errors and preserve formatting
      const processedText = postProcessOCRText(text);

      // Preserve line structure while cleaning up excessive whitespace
      const lines = processedText.split('\n');
      const cleanedLines = lines.map(line => {
        // Preserve leading whitespace (indentation) but clean up trailing
        const leadingWhitespace = line.match(/^\s*/)?.[0] || '';
        const trimmedContent = line.trimEnd();
        return leadingWhitespace + trimmedContent;
      });
      
      const finalText = cleanedLines.join('\n').trim();

      setOcrState(prev => ({
        ...prev,
        isProcessing: false,
        progress: 100,
        text: finalText || 'No text detected in the image.',
        error: null,
        hasProcessed: true // Mark as processed
      }));

      // Start session timer ONLY after OCR completes successfully
      startSessionTimer();

    } catch (error) {
      console.error('OCR Error:', error);
      setOcrState(prev => ({
        ...prev,
        isProcessing: false,
        error: 'Could not detect readable text. Please try a clearer image.',
        progress: 0
      }));
    }
  }, [ocrState.imageFile, startSessionTimer]);

  // Copy text
  const handleCopy = useCallback(() => {
    if (ocrState.text) {
      navigator.clipboard.writeText(ocrState.text);
      updateActivity();
    }
  }, [ocrState.text, updateActivity]);

  // Download text
  const handleDownload = useCallback(() => {
    if (ocrState.text) {
      const blob = new Blob([ocrState.text], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'extracted-text.txt';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      updateActivity();
    }
  }, [ocrState.text, updateActivity]);

  // Clear
  const handleClear = useCallback(() => {
    clearSession();
  }, [clearSession]);

  // Upload another
  const handleUploadAnother = useCallback(() => {
    clearSession();
  }, [clearSession]);

  // Text change
  const handleTextChange = useCallback((text: string) => {
    setOcrState(prev => ({ ...prev, text }));
    updateActivity();
  }, [updateActivity]);

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      
      <main className="flex-1 px-4 sm:px-6 py-8 sm:py-12">
        {/* Hero Section */}
        <div className="max-w-4xl mx-auto text-center mb-6 sm:mb-8">
          <h1 className="text-2xl sm:text-3xl md:text-4xl lg:text-5xl font-bold text-gray-900 mb-3 sm:mb-4 px-2">
            Turn Screenshots Into Editable Text Instantly
          </h1>
          <p className="text-sm sm:text-base md:text-lg text-gray-600 max-w-2xl mx-auto px-4">
            Extract text from screenshots, images, and photos in seconds. No signup required.
          </p>
        </div>

        {/* Upload Area - shown when no image uploaded */}
        {!ocrState.imagePreview ? (
          <>
            <UploadArea onFileSelect={handleFileSelect} isProcessing={ocrState.isProcessing} />
            <PrivacyNotice />
          </>
        ) : ocrState.isProcessing ? (
          /* Processing State - shown during OCR */
          <ProcessingState progress={ocrState.progress} />
        ) : !ocrState.hasProcessed ? (
          /* Preview Section - shown after upload but before processing */
          <>
            <PreviewSection
              imagePreview={ocrState.imagePreview}
              onProcess={processOCR}
              onUploadAnother={handleUploadAnother}
              isProcessing={ocrState.isProcessing}
            />
            <PrivacyNotice />
          </>
        ) : (
          /* Result Section - shown after OCR completes */
          <>
            <ResultSection
              ocrState={ocrState}
              sessionState={sessionState}
              onCopy={handleCopy}
              onDownload={handleDownload}
              onClear={handleClear}
              onUploadAnother={handleUploadAnother}
              onTextChange={handleTextChange}
              timeRemaining={timeRemaining}
            />
            <PrivacyNotice />
          </>
        )}

        {/* Error Message */}
        {ocrState.error && (
          <div className="max-w-md mx-auto mt-6 p-4 bg-red-50 border border-red-200 rounded-lg text-center">
            <p className="text-sm text-red-700">{ocrState.error}</p>
            <button
              onClick={handleClear}
              className="mt-2 text-sm text-red-600 hover:text-red-800 font-medium"
            >
              Try Again
            </button>
          </div>
        )}

        {/* Features Section - Only show on homepage when no image is uploaded */}
        {!ocrState.imagePreview && (
          <>
            {/* How It Works Section */}
            <section className="max-w-6xl mx-auto mt-20">
              <h2 className="text-2xl md:text-3xl font-bold text-gray-900 text-center mb-12">How It Works</h2>
              <div className="grid md:grid-cols-3 gap-8">
                <div className="text-center">
                  <div className="w-16 h-16 mx-auto mb-4 bg-blue-100 rounded-full flex items-center justify-center">
                    <svg className="w-8 h-8 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                    </svg>
                  </div>
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">1. Upload Image</h3>
                  <p className="text-gray-600 text-sm">Drag & drop, click to upload, or paste a screenshot directly</p>
                </div>
                <div className="text-center">
                  <div className="w-16 h-16 mx-auto mb-4 bg-blue-100 rounded-full flex items-center justify-center">
                    <svg className="w-8 h-8 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                    </svg>
                  </div>
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">2. Process Image</h3>
                  <p className="text-gray-600 text-sm">Click "Process Image" to extract text using OCR</p>
                </div>
                <div className="text-center">
                  <div className="w-16 h-16 mx-auto mb-4 bg-blue-100 rounded-full flex items-center justify-center">
                    <svg className="w-8 h-8 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                    </svg>
                  </div>
                  <h3 className="text-lg font-semibold text-gray-900 mb-2">3. Copy & Use</h3>
                  <p className="text-gray-600 text-sm">Copy the extracted text, download as TXT, or edit directly</p>
                </div>
              </div>
            </section>

            {/* Features Section */}
            <section className="max-w-6xl mx-auto mt-20">
              <h2 className="text-2xl md:text-3xl font-bold text-gray-900 text-center mb-12">Why Choose TextFromShot?</h2>
              <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
                <div className="bg-white p-6 rounded-xl border border-gray-200">
                  <div className="flex items-center gap-3 mb-3">
                    <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                    </svg>
                    <h3 className="text-lg font-semibold text-gray-900">100% Private</h3>
                  </div>
                  <p className="text-gray-600 text-sm">All processing happens in your browser. Your images never leave your device.</p>
                </div>
                <div className="bg-white p-6 rounded-xl border border-gray-200">
                  <div className="flex items-center gap-3 mb-3">
                    <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                    <h3 className="text-lg font-semibold text-gray-900">Lightning Fast</h3>
                  </div>
                  <p className="text-gray-600 text-sm">Get extracted text in seconds. No waiting for uploads or server processing.</p>
                </div>
                <div className="bg-white p-6 rounded-xl border border-gray-200">
                  <div className="flex items-center gap-3 mb-3">
                    <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <h3 className="text-lg font-semibold text-gray-900">Auto Delete</h3>
                  </div>
                  <p className="text-gray-600 text-sm">Session data automatically deletes after 10 minutes or when you leave.</p>
                </div>
                <div className="bg-white p-6 rounded-xl border border-gray-200">
                  <div className="flex items-center gap-3 mb-3">
                    <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
                    </svg>
                    <h3 className="text-lg font-semibold text-gray-900">Mobile Friendly</h3>
                  </div>
                  <p className="text-gray-600 text-sm">Works perfectly on Android, iPhone, and tablets. Upload from gallery or camera.</p>
                </div>
                <div className="bg-white p-6 rounded-xl border border-gray-200">
                  <div className="flex items-center gap-3 mb-3">
                    <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <h3 className="text-lg font-semibold text-gray-900">No Signup</h3>
                  </div>
                  <p className="text-gray-600 text-sm">Start extracting text immediately. No account creation or login required.</p>
                </div>
                <div className="bg-white p-6 rounded-xl border border-gray-200">
                  <div className="flex items-center gap-3 mb-3">
                    <svg className="w-6 h-6 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <h3 className="text-lg font-semibold text-gray-900">Completely Free</h3>
                  </div>
                  <p className="text-gray-600 text-sm">No hidden costs, no premium tiers. Free to use for personal and commercial projects.</p>
                </div>
              </div>
            </section>

            {/* Use Cases Section */}
            <section className="max-w-6xl mx-auto mt-20 mb-12">
              <h2 className="text-2xl md:text-3xl font-bold text-gray-900 text-center mb-12">Perfect For</h2>
              <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-gray-50 p-4 rounded-lg text-center">
                  <p className="text-gray-700 font-medium">📚 Students</p>
                  <p className="text-sm text-gray-500 mt-1">Extract text from textbook photos</p>
                </div>
                <div className="bg-gray-50 p-4 rounded-lg text-center">
                  <p className="text-gray-700 font-medium">💼 Professionals</p>
                  <p className="text-sm text-gray-500 mt-1">Convert document screenshots to text</p>
                </div>
                <div className="bg-gray-50 p-4 rounded-lg text-center">
                  <p className="text-gray-700 font-medium">🌐 Translators</p>
                  <p className="text-sm text-gray-500 mt-1">Extract text for translation work</p>
                </div>
                <div className="bg-gray-50 p-4 rounded-lg text-center">
                  <p className="text-gray-700 font-medium">📱 Everyone</p>
                  <p className="text-sm text-gray-500 mt-1">Copy text from any image instantly</p>
                </div>
              </div>
            </section>
          </>
        )}
      </main>

      <Footer />
      
      {/* Feedback Widget */}
      <FeedbackWidget />
    </div>
  );
};

// SEO Page Component
interface SEOPageProps {
  pagePath: string;
}

const SEOPage: React.FC<SEOPageProps> = ({ pagePath }) => {
  const pageData = seoPagesData[pagePath];
  useLocation(); // Track location for analytics later
  
  if (!pageData) {
    return <div>Page not found</div>;
  }

  // Update SEO meta tags
  useSEO(pageData.title, pageData.description, pageData.keywords);

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      
      <main className="flex-1 px-6 py-12">
        <div className="max-w-4xl mx-auto">
          <h1 className="text-3xl md:text-4xl font-bold text-gray-900 mb-4">{pageData.h1}</h1>
          <p className="text-lg text-gray-600 mb-8">{pageData.description}</p>
          
          {/* OCR Tool embedded */}
          <OCRTool />
          
          {/* FAQ Section */}
          <div className="mt-16">
            <h2 className="text-2xl font-bold text-gray-900 mb-6">Frequently Asked Questions</h2>
            <div className="space-y-6">
              <div className="bg-white rounded-lg border border-gray-200 p-6">
                <h3 className="text-lg font-semibold text-gray-900 mb-2">Is this tool free?</h3>
                <p className="text-gray-600">Yes, TextFromShot is completely free to use. No signup or payment required.</p>
              </div>
              <div className="bg-white rounded-lg border border-gray-200 p-6">
                <h3 className="text-lg font-semibold text-gray-900 mb-2">Is my data secure?</h3>
                <p className="text-gray-600">Absolutely. All OCR processing happens locally in your browser. Your images are never uploaded to any server and are automatically deleted after 10 minutes.</p>
              </div>
              <div className="bg-white rounded-lg border border-gray-200 p-6">
                <h3 className="text-lg font-semibold text-gray-900 mb-2">What image formats are supported?</h3>
                <p className="text-gray-600">We support PNG, JPG, JPEG, and WEBP formats up to 10MB in size.</p>
              </div>
              <div className="bg-white rounded-lg border border-gray-200 p-6">
                <h3 className="text-lg font-semibold text-gray-900 mb-2">Does it work on mobile?</h3>
                <p className="text-gray-600">Yes! TextFromShot works perfectly on Android, iPhone, and tablets. You can upload images from your gallery or take photos directly.</p>
              </div>
            </div>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
};

// About Page Component
const AboutPage: React.FC = () => {
  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 px-6 py-12">
        <div className="max-w-3xl mx-auto">
          <h1 className="text-3xl font-bold text-gray-900 mb-6">About TextFromShot</h1>
          <div className="prose prose-lg text-gray-600">
            <p className="mb-4">
              TextFromShot is a lightweight, privacy-focused OCR utility that helps you extract text from screenshots and images instantly.
            </p>
            <p className="mb-4">
              TextFromShot processes all images directly in your browser, ensuring your data never leaves your device. This approach provides complete privacy and security while delivering fast, accurate text extraction.
            </p>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">Our Mission</h2>
            <p className="mb-4">
              We believe that useful tools should be simple, fast, and respectful of user privacy. TextFromShot is designed to solve one problem extremely well: converting screenshots into editable text with minimal friction.
            </p>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">Key Features</h2>
            <ul className="list-disc list-inside space-y-2 mb-4">
              <li>No signup required</li>
              <li>Browser-side OCR processing</li>
              <li>Automatic session deletion after 10 minutes</li>
              <li>Mobile-friendly design</li>
              <li>Fast and lightweight</li>
              <li>Completely free to use</li>
            </ul>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
};

// Privacy Page Component
const PrivacyPage: React.FC = () => {
  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 px-6 py-12">
        <div className="max-w-3xl mx-auto">
          <h1 className="text-3xl font-bold text-gray-900 mb-6">Privacy Policy</h1>
          <div className="prose prose-lg text-gray-600">
            <p className="mb-4">
              Your privacy is our top priority. TextFromShot is designed to process all images locally in your browser, keeping your data completely private and secure.
            </p>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">Data Collection</h2>
            <p className="mb-4">
              We do NOT collect, store, or transmit any of the following:
            </p>
            <ul className="list-disc list-inside space-y-2 mb-4">
              <li>Uploaded images</li>
              <li>Extracted text content</li>
              <li>Personal information</li>
              <li>User accounts or login data</li>
            </ul>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">How It Works</h2>
            <p className="mb-4">
              All processing happens entirely in your browser. Your images are processed locally and never uploaded or transmitted anywhere. Your session data (uploaded images and extracted text) is automatically deleted after 10 minutes of inactivity or when you leave the page.
            </p>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">Your Data</h2>
            <p className="mb-4">
              Your files and extracted text remain on your device at all times. Nothing is saved, logged, or tracked. Your data exists only temporarily in your browser and is automatically cleared when you're done.
            </p>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">Third-Party Services</h2>
            <p className="mb-4">
              We may use Google Analytics to understand website usage and improve our service. This does not track any personal information or content you process through the OCR tool.
            </p>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">Contact</h2>
            <p className="mb-4">
              If you have any questions about our privacy practices, please contact us through our contact page.
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
};

// Contact Page Component
const ContactPage: React.FC = () => {
  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 px-6 py-12">
        <div className="max-w-3xl mx-auto">
          <h1 className="text-3xl font-bold text-gray-900 mb-6">Contact Us</h1>
          <div className="bg-white rounded-lg border border-gray-200 p-6">
            <p className="text-gray-600 mb-6">
              Have questions, suggestions, or feedback? We'd love to hear from you!
            </p>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Name</label>
                <input
                  type="text"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  placeholder="Your name"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Email</label>
                <input
                  type="email"
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  placeholder="your@email.com"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Message</label>
                <textarea
                  rows={5}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 resize-none"
                  placeholder="Your message..."
                />
              </div>
              <button className="w-full py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium">
                Send Message
              </button>
            </div>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
};

// Terms Page Component
const TermsPage: React.FC = () => {
  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-1 px-6 py-12">
        <div className="max-w-3xl mx-auto">
          <h1 className="text-3xl font-bold text-gray-900 mb-6">Terms of Service</h1>
          <div className="prose prose-lg text-gray-600">
            <p className="mb-4">
              By using TextFromShot, you agree to the following terms:
            </p>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">Acceptable Use</h2>
            <p className="mb-4">
              You may use TextFromShot for personal and commercial purposes. However, you agree not to:
            </p>
            <ul className="list-disc list-inside space-y-2 mb-4">
              <li>Use the service for illegal purposes</li>
              <li>Process copyrighted material without permission</li>
              <li>Attempt to reverse engineer or abuse the service</li>
              <li>Use automated scripts to overload the service</li>
            </ul>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">Disclaimer</h2>
            <p className="mb-4">
              TextFromShot is provided "as is" without any warranties. We do not guarantee the accuracy of OCR results and are not responsible for any errors or omissions in extracted text.
            </p>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">Limitation of Liability</h2>
            <p className="mb-4">
              TextFromShot shall not be liable for any damages arising from the use or inability to use this service.
            </p>
            <h2 className="text-2xl font-semibold text-gray-900 mt-8 mb-4">Changes to Terms</h2>
            <p className="mb-4">
              We reserve the right to modify these terms at any time. Continued use of the service constitutes acceptance of the updated terms.
            </p>
          </div>
        </div>
      </main>
      <Footer />
    </div>
  );
};

// Main App Component
const App: React.FC = () => {
  return (
    <Router>
      <Routes>
        <Route path="/" element={<OCRTool />} />
        <Route path="/screenshot-to-text" element={<SEOPage pagePath="/screenshot-to-text" />} />
        <Route path="/image-to-text" element={<SEOPage pagePath="/image-to-text" />} />
        <Route path="/ocr-online" element={<SEOPage pagePath="/ocr-online" />} />
        <Route path="/png-to-text" element={<SEOPage pagePath="/png-to-text" />} />
        <Route path="/jpg-to-text" element={<SEOPage pagePath="/jpg-to-text" />} />
        <Route path="/extract-text-from-image" element={<SEOPage pagePath="/extract-text-from-image" />} />
        <Route path="/about" element={<AboutPage />} />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="/contact" element={<ContactPage />} />
        <Route path="/terms" element={<TermsPage />} />
      </Routes>
    </Router>
  );
};

export default App;
