import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Badge, Button, Input, Tabs, TabsContent, TabsList, TabsTrigger } from '.';

describe('shared interface primitives', () => {
  it('renders button variants as native, non-submitting controls by default', () => {
    const html = renderToStaticMarkup(<Button variant="outline" size="sm">Refresh</Button>);
    expect(html).toContain('type="button"');
    expect(html).toContain('Refresh');
    expect(html).toContain('border-border');
  });

  it('renders form inputs with caller-provided accessible labels and types', () => {
    const html = renderToStaticMarkup(<label htmlFor="market-search">Search<Input id="market-search" type="search" /></label>);
    expect(html).toContain('for="market-search"');
    expect(html).toContain('id="market-search"');
    expect(html).toContain('type="search"');
  });

  it('communicates status with visible text as well as styling', () => {
    const html = renderToStaticMarkup(<Badge variant="warning">Stale</Badge>);
    expect(html).toContain('Stale');
    expect(html).toContain('border-warning');
  });

  it('exposes tab selection and panel relationships to assistive technology', () => {
    const html = renderToStaticMarkup(<Tabs value="crypto" onValueChange={() => {}}>
      <TabsList aria-label="Asset class"><TabsTrigger value="crypto">Crypto</TabsTrigger><TabsTrigger value="stock">Stocks</TabsTrigger></TabsList>
      <TabsContent value="crypto">Crypto markets</TabsContent>
    </Tabs>);
    expect(html).toContain('role="tablist" aria-label="Asset class"');
    expect(html).toContain('role="tab" aria-selected="true"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('aria-controls=');
  });
});
