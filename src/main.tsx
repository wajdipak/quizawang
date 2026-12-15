import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ScrollProgressBar } from './components/ScrollProgressBar.tsx';
import { useSmoothScroll } from './hooks/useSmoothScroll.ts';
import './index.css';

function Root() {
  useSmoothScroll();
  return (
    <>
      <ScrollProgressBar />
      <App />
    </>
  );
}

createRoot(document.getElementById('root')!).render(<Root />);
