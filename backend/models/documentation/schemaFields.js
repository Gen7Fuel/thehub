const { Schema } = require('mongoose');

const audienceSchema = new Schema({
  roleIds: [{ type: Schema.Types.ObjectId, ref: 'Role' }],
  userIds: [{ type: Schema.Types.ObjectId, ref: 'User' }],
}, { _id: false, strict: 'throw' });

const slug = {
  type: String,
  required: true,
  trim: true,
  lowercase: true,
  maxlength: 120,
  match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
};

const options = { timestamps: true, optimisticConcurrency: true, strict: 'throw' };

module.exports = { audienceSchema, slug, options };
