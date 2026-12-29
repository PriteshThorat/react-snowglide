import { useEffect, useRef } from 'react'
import { startSnow } from './engine/engine'

export interface SnowEffectProps {
  theme?: 'light' | 'dark'
}

const SnowEffect = ({ theme = 'light' }: SnowEffectProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const frontRef = useRef<HTMLCanvasElement>(null)
  const themeRef = useRef(theme)
  themeRef.current = theme

  useEffect(() => {
    const canvas = canvasRef.current
    const front = frontRef.current
    if (!canvas || !front) return
    const page = canvas.closest('main') ?? document.body
    return startSnow(canvas, front, page, () => themeRef.current)
  }, [])

  return (
    <div className="snow-layer forced-colors:hidden">
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        data-ef-decoration=""
        className="snow-canvas"
      />
      <canvas
        ref={frontRef}
        hidden
        aria-hidden="true"
        data-ef-decoration=""
        className="snow-front-canvas"
        dir="ltr"
        style={{ zIndex: 3 }}
      />
    </div>
  )
}

export default SnowEffect