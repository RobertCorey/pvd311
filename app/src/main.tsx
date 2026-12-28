import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import './print-frames.css';
import './print.css';
import App from './App';
import { I18nProvider } from './i18n';
import { initAnalytics } from './lib/analytics';
import { keepCurrent } from './lib/update';

initAnalytics();

keepCurrent();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <I18nProvider>
        <App />
      </I18nProvider>
    </BrowserRouter>
  </StrictMode>,
);
