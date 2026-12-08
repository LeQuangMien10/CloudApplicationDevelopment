import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ListNotificationsQuery } from './list-notifications.query.js';

/** Giống ValidationPipe toàn cục (transform: true): query string luôn là chuỗi. */
async function parse(query: Record<string, string>) {
  const dto = plainToInstance(ListNotificationsQuery, query);
  return { dto, errors: await validate(dto) };
}

describe('ListNotificationsQuery', () => {
  it('mặc định trang 1, 20 dòng, lấy cả đã đọc', async () => {
    const { dto, errors } = await parse({});
    expect(errors).toHaveLength(0);
    expect(dto).toMatchObject({ page: 1, limit: 20, unreadOnly: false });
  });

  it.each([
    ['true', true],
    ['false', false],
  ])('unreadOnly=%s thành %s', async (value, expected) => {
    const { dto, errors } = await parse({ unreadOnly: value });
    expect(errors).toHaveLength(0);
    expect(dto.unreadOnly).toBe(expected);
  });

  it.each(['1', 'yes', 'TRUE', ''])(
    'unreadOnly=%s bị từ chối, không ngầm hiểu thành true hay false',
    async (value) => {
      const { errors } = await parse({ unreadOnly: value });
      expect(errors.map((e) => e.property)).toEqual(['unreadOnly']);
    },
  );

  it.each(['0', '51', 'abc'])('limit=%s bị từ chối', async (value) => {
    const { errors } = await parse({ limit: value });
    expect(errors.map((e) => e.property)).toEqual(['limit']);
  });
});
