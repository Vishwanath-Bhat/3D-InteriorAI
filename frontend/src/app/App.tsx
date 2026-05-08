import { useCallback, useState } from 'react'
import { BlueprintWorkspace } from '../features/blueprint'
import { SplashLoader } from '../features/splash/SplashLoader'

export default function App() {
  const [booted, setBooted] = useState(false)
  const onBoot = useCallback(() => setBooted(true), [])

  return (
    <>
      {!booted && <SplashLoader onComplete={onBoot} />}
      {booted && <BlueprintWorkspace />}
    </>
  )
}
