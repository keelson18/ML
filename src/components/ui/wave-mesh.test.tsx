import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WaveMesh } from './wave-mesh';

describe('WaveMesh', () => {
  it('renders a decorative canvas hidden from assistive technology', () => {
    const markup = renderToStaticMarkup(<WaveMesh className="marketing-wave pointer-events-none" crests />);
    expect(markup).toContain('<canvas');
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('pointer-events-none');
  });
});
