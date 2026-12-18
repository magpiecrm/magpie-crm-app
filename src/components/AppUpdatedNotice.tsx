import { useEffect } from 'react'
import { toast } from './ui/toast'
import { APP_UPDATED_EVENT } from '../start'

/**
 * Offers a reload when this page turns out to be older than the app (a server
 * function it calls is gone after an update: see workspaceFetch). Once a page:
 * the error where the action failed says the same thing.
 */
export function AppUpdatedNotice() {
  useEffect(() => {
    let shown = false
    const onUpdated = () => {
      if (shown) return
      shown = true
      toast.info('A new version is ready', {
        description: 'Reload the page to carry on. Anything not yet saved on this page is lost.',
        action: { label: 'Reload', onClick: () => window.location.reload() },
        duration: 60_000,
      })
    }
    window.addEventListener(APP_UPDATED_EVENT, onUpdated)
    return () => window.removeEventListener(APP_UPDATED_EVENT, onUpdated)
  }, [])
  return null
}
