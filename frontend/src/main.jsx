import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { wakeServer } from './lib/api'

// Wake the (possibly sleeping) server straight away, and again whenever
// the app comes back to the screen after a while, so it's ready sooner.
wakeServer()
let hiddenAt = 0
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now()
  else if (Date.now() - hiddenAt > 5 * 60 * 1000) wakeServer()
})

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// Makes the app installable on the tablet. Only in the built app, so it
// never interferes with `npm run dev` on your PC.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => console.error('Service worker failed:', err))
  })
}
