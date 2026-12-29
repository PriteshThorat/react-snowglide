import { render } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import SnowEffect from '../src/components/SnowEffect'

describe('SnowEffect', () => {
  it('renders without crashing', () => {
    const { container } = render(<SnowEffect />)

    expect(container.firstChild).toBeInTheDocument()
  })
})