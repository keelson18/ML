import { AuthProvider, useAuth } from './context/AuthContext';
import { useEffect, useState } from 'react';
import { ThemeProvider } from './context/ThemeContext';
import AuthScreen from './components/AuthScreen';
import Dashboard from './components/Dashboard';
import LandingPage from './components/LandingPage';
import ErrorBoundary from './components/ErrorBoundary';
import { MuiThemeBridge } from './components/mui/MuiThemeBridge';


function AppSplashScreen() {
  return (
    <main className="app-splash" role="status" aria-live="polite" aria-busy="true">
      <div className="app-splash-content">
        <div className="app-splash-mark" aria-hidden="true">
        <img 
      src="/logo.png" 
      alt="Quantum Intelligence Logo" 
      className="w-4 h-4 object-contain" 
        />
        </div>
        <p className="app-splash-eyebrow">MARKET INTELLIGENCE</p>
        <h1>Quantum <span>Intelligence</span></h1>
        <div className="app-splash-progress" aria-hidden="true"><span /></div>
        <p className="app-splash-status">Preparing your workspace</p>
      </div>
    </main>
  );
}

function Gate() {
  const { session, loading } = useAuth();
  const [pathname, setPathname] = useState(window.location.pathname);

  useEffect(() => {
    const syncPath = () => setPathname(window.location.pathname);
    window.addEventListener('popstate', syncPath);
    return () => window.removeEventListener('popstate', syncPath);
  }, []);

  const navigate = (path: '/login' | '/signup' | '/') => {
    if (window.location.pathname !== path) window.history.pushState({}, '', path);
    setPathname(path);
  };

  if (loading) {
    return <AppSplashScreen />;
  }
  if (session) return <Dashboard />;
  if (pathname === '/login' || pathname === '/signup') {
    return <AuthScreen initialMode={pathname === '/signup' ? 'signup' : 'signin'} onHome={() => navigate('/')} onModeChange={(mode) => navigate(mode === 'signup' ? '/signup' : '/login')} />;
  }
  return <LandingPage onSignIn={() => navigate('/login')} onSignUp={() => navigate('/signup')} />;
}

export default function App() {
  return (
    <AuthProvider>
      <ThemeProvider>
        <MuiThemeBridge>
          <ErrorBoundary>
            <Gate />
          </ErrorBoundary>
        </MuiThemeBridge>
      </ThemeProvider>
    </AuthProvider>
  );
}
