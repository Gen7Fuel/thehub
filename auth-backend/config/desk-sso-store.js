async function createDeskSsoStore(connection, InvalidGrant) {
  const collection = connection.db.collection('desk_oidc_state');
  await collection.createIndexes([
    { key: { expiresAt: 1 }, expireAfterSeconds: 0 },
    { key: { model: 1, 'payload.uid': 1 } },
    { key: { 'payload.grantId': 1 } },
  ]);

  return class DeskSsoStore {
    constructor(model) {
      this.model = model;
    }

    key(id) {
      return `${this.model}:${id}`;
    }

    async upsert(id, payload, expiresIn) {
      await collection.updateOne({ _id: this.key(id) }, {
        $set: { model: this.model, payload, expiresAt: new Date(Date.now() + expiresIn * 1000) },
      }, { upsert: true });
    }

    async find(id) {
      return (await collection.findOne({
        _id: this.key(id), expiresAt: { $gt: new Date() },
      }))?.payload;
    }

    async findByUid(uid) {
      return (await collection.findOne({
        model: this.model, 'payload.uid': uid, expiresAt: { $gt: new Date() },
      }))?.payload;
    }

    async consume(id) {
      const now = new Date();
      const { modifiedCount } = await collection.updateOne({
        _id: this.key(id),
        expiresAt: { $gt: now },
        'payload.consumed': { $exists: false },
      }, { $set: { 'payload.consumed': Math.floor(now.getTime() / 1000) } });
      if (modifiedCount !== 1) throw new InvalidGrant('The authorization code is unavailable.');
    }

    async destroy(id) {
      await collection.deleteOne({ _id: this.key(id) });
    }

    async revokeByGrantId(grantId) {
      await collection.deleteMany({ model: this.model, 'payload.grantId': grantId });
    }
  };
}

module.exports = { createDeskSsoStore };
