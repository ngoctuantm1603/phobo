import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ForbiddenScreen } from './router';
import { router } from './router';

afterEach(cleanup);

describe('WEB-03 forbidden screen', () => {
  it('có đường quay về tổng quan', () => {
    render(
      <MemoryRouter>
        <ForbiddenScreen />
      </MemoryRouter>,
    );

    expect(screen.getByText('Không có quyền truy cập (403)')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Về tổng quan' }).getAttribute('href')).toBe('/');
  });
});

it('có route /help trong vùng đã đăng nhập', () => {
  const walk = (routes: typeof router.routes): string[] =>
    routes
      .flatMap((route) => [route.path, ...(route.children ? walk(route.children) : [])])
      .filter(Boolean) as string[];
  expect(walk(router.routes)).toContain('/help');
});
