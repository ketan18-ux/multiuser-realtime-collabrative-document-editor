import { HttpError } from '../utils/httpError.js';

export function createUserService({ db }) {
  async function getProfile(userId) {
    const user = await db.users.findById(userId);
    if (!user) throw HttpError.notFound('User not found.');
    return user;
  }

  async function updateProfile(userId, { name }) {
    const user = await db.users.updateName(userId, name);
    if (!user) throw HttpError.notFound('User not found.');
    return user;
  }

  return { getProfile, updateProfile };
}
