import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { ForbiddenScreen } from './router';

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
