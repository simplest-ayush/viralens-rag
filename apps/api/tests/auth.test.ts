import { describe, expect, it } from 'vitest';
import { app, createUser, prisma, request } from './helpers';

describe('authentication', () => {
  it('signs a user up, hashes the password and sets an httpOnly session cookie', async () => {
    const email = `signup-${Date.now()}@example.com`;
    const response = await request(app).post('/api/auth/signup').send({ name: 'Ada', email: email.toUpperCase(), password: 'supersecret1' });

    expect(response.status).toBe(201);
    expect(response.body.user).toMatchObject({ email, name: 'Ada' });
    expect(response.body.user.passwordHash).toBeUndefined();

    const cookie = (response.headers['set-cookie'] as unknown as string[])[0]!;
    expect(cookie).toMatch(/^vl_token=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);

    const stored = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(stored.passwordHash).not.toContain('supersecret1');
    expect(stored.passwordHash).toMatch(/^\$2[aby]\$/); // bcrypt
  });

  it('rejects duplicate emails and invalid input', async () => {
    const user = await createUser();
    const duplicate = await request(app).post('/api/auth/signup').send({ name: 'X', email: user.email, password: 'another-password' });
    expect(duplicate.status).toBe(409);

    const weak = await request(app).post('/api/auth/signup').send({ name: 'X', email: 'weak@example.com', password: 'short' });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe('VALIDATION_ERROR');

    const badEmail = await request(app).post('/api/auth/signup').send({ name: 'X', email: 'not-an-email', password: 'long-enough-pw' });
    expect(badEmail.status).toBe(400);
  });

  it('logs in with correct credentials and rejects wrong ones with the same message', async () => {
    const user = await createUser();

    const ok = await request(app).post('/api/auth/login').send({ email: user.email, password: user.password });
    expect(ok.status).toBe(200);
    expect(ok.headers['set-cookie']).toBeDefined();

    const wrongPassword = await request(app).post('/api/auth/login').send({ email: user.email, password: 'wrong-password' });
    const unknownUser = await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'wrong-password' });
    expect(wrongPassword.status).toBe(401);
    expect(unknownUser.status).toBe(401);
    // No user enumeration: both failures are indistinguishable.
    expect(wrongPassword.body).toEqual(unknownUser.body);
  });

  it('keeps the session across requests (cookie and bearer) and ends it on logout', async () => {
    const user = await createUser('Grace Hopper');

    const me = await request(app).get('/api/auth/me').set('Cookie', user.cookie);
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ id: user.id, email: user.email, name: 'Grace Hopper' });

    const token = user.cookie.split('=')[1]!;
    const bearer = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(bearer.status).toBe(200);

    const logout = await request(app).post('/api/auth/logout').set('Cookie', user.cookie);
    expect(logout.status).toBe(200);
    expect((logout.headers['set-cookie'] as unknown as string[])[0]).toMatch(/vl_token=;/);
  });

  it('protects every private route from anonymous and forged requests', async () => {
    const routes: Array<['get' | 'post' | 'delete' | 'patch', string]> = [
      ['get', '/api/auth/me'],
      ['get', '/api/documents'],
      ['post', '/api/documents/upload'],
      ['get', '/api/documents/some-id'],
      ['delete', '/api/documents/some-id'],
      ['post', '/api/documents/some-id/replace'],
      ['get', '/api/documents/some-id/status'],
      ['get', '/api/documents/some-id/versions'],
      ['get', '/api/documents/some-id/file'],
      ['get', '/api/conversations'],
      ['post', '/api/conversations'],
      ['patch', '/api/conversations/some-id'],
      ['delete', '/api/conversations/some-id'],
      ['post', '/api/chat'],
      ['get', '/api/chat/some-id/messages'],
      ['get', '/api/sources/some-id'],
    ];
    for (const [method, path] of routes) {
      const anonymous = await request(app)[method](path);
      expect(anonymous.status, `${method.toUpperCase()} ${path}`).toBe(401);
      expect(anonymous.body.error.code).toBe('UNAUTHORIZED');
    }

    const forged = await request(app).get('/api/documents').set('Cookie', 'vl_token=eyJhbGciOiJub25lIn0.eyJzdWIiOiJhZG1pbiJ9.');
    expect(forged.status).toBe(401);
  });

  it('rejects state-changing requests from foreign origins (CSRF)', async () => {
    const user = await createUser();
    const response = await request(app)
      .post('/api/conversations')
      .set('Cookie', user.cookie)
      .set('Origin', 'https://evil.example')
      .send({});
    expect(response.status).toBe(403);
  });
});
