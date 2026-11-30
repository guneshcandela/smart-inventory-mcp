/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'Segoe UI', 'Roboto', 'Helvetica Neue', 'Arial', 'sans-serif'],
        display: ['Inter', 'Segoe UI', 'Roboto', 'Arial', 'sans-serif'],
      },
      colors: {
        brand: {
          50: '#eef4ff',
          100: '#dbe6fe',
          200: '#bfd3fe',
          300: '#93b4fd',
          400: '#608bfa',
          500: '#3b65f5',
          600: '#2547ea',
          700: '#1d35d7',
          800: '#1e2eae',
          900: '#1e2d89',
          950: '#0f1734',
        },
        kiosk: {
          red: '#d62828',
          redDark: '#a61b1b',
          amber: '#f7b500',
          cream: '#fff8ec',
          ink: '#1b1b1f',
          green: '#16a34a',
          greenDark: '#11823b',
        },
      },
      keyframes: {
        marquee: {
          '0%': { transform: 'translateX(0)' },
          '100%': { transform: 'translateX(-50%)' },
        },
        flash: {
          '0%': { boxShadow: '0 0 0 0 rgba(247, 181, 0, 0.9)' },
          '100%': { boxShadow: '0 0 0 14px rgba(247, 181, 0, 0)' },
        },
        'slide-up': {
          '0%': { transform: 'translateY(16px)', opacity: '0' },
          '100%': { transform: 'translateY(0)', opacity: '1' },
        },
        'fade-in': {
          '0%': { opacity: '0' },
          '100%': { opacity: '1' },
        },
      },
      animation: {
        marquee: 'marquee var(--marquee-duration, 40s) linear infinite',
        flash: 'flash 1.2s ease-out 2',
        'slide-up': 'slide-up 0.22s ease-out',
        'fade-in': 'fade-in 0.18s ease-out',
      },
    },
  },
  plugins: [],
};
